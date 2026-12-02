# TIER-AUDIT.md — Tier-to-feature + customer role + pricing jump review

> **Status (2026-08-15):** PLAN, scope for the pre-launch review. This is a **pre-H0 review** — the tier model, the customer role, and the pricing jumps all need to be locked before H0 starts, because H0's role matrix (in [`RBAC.md`](./RBAC.md)) depends on which features land at which tier, and several gaps in this doc drive the capability assignments in H0.
>
> **Author:** Morgan Getkin (AI-assisted; AI-assisted; direction: 2026-08-15).
> **Supersedes:** the inline `requireTier(...)` calls scattered across 10 routes (consolidated into a central tier-to-feature map here); the "AI is Pro+Corporate" claim in [`PRICING-V2.md`](./archive/2026-08-closed-sessions/PRICING-V2.md) (re-evaluated in §3).
> **Pairs with:** [`RBAC.md`](./RBAC.md) H0 (the role model — H0's capability matrix is gated by tier; this doc defines which tier gets which features); [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) (the customer role is a new auth context added here, with the UI surface in CUSTOMER-PORTAL.md Phase 3); [`PRICING-V2.md`](./archive/2026-08-closed-sessions/PRICING-V2.md) (the locked pricing baseline — the canonical tier table for Solo/Pro/Business/Corporate); [`PRICING-DECISION-LOG.md`](./archive/2026-08-closed-sessions/PRICING-DECISION-LOG.md) (the audit trail for the 2026-08-10/11 pricing decisions); [`DESIGN.md`](./DESIGN.md) §6.1 (the canonical tier table that ships on `pricing.html`); [`PRODUCT.md`](./PRODUCT.md) §4 (the tier model — the marketing copy lives here).
> **Brand:** Tidy / TidySuite. Not TidySuite.
> **Distribution:** INTERNAL — not for client distribution.

## 0. Context (read first)

### 0.1 What this doc is

A pre-launch review of three things that have to be locked before H0 (RBAC) ships:

1. **The customer role** — a new auth context (parallel to the service provider in H2) that lets end customers sign in to `/portal/*`, see their own data, sign bids, pay invoices, and message the operator. This is the third external user type — `member` (internal) + `service_provider` (external, scoped to jobs) + `customer` (external, scoped to their own service data).

2. **The tier-to-feature matrix** — which features land at which tier, audit of the gaps, and recommendations to fix before launch.

3. **The pricing jumps** — are the Free→Solo, Solo→Pro, Pro→Business, Business→Corporate jumps worth the feature spread? Where are the gaps? What's a "feature spread that's worth $X" vs. a "feature spread that feels like paying for more of the same"? **Per the v3 pricing revision (2026-08-18):** Free→Solo is $19 (was $24), Solo→Pro is $20 (was $35), Pro→Business is $30 (was $40), Business→Corporate is $50+ (was $40+). All jumps are smaller, all are feature-led per the 12 TIER-AUDIT fixes.

This doc is the **last review before H0 starts.** Once it's locked, H0 ships the role model, then H1-H6 follow.

### 0.2 What this doc is NOT

- **NOT a pricing change.** The dollar amounts ($0/$19/$39/$69/$119+) are locked per [`DESIGN.md`](./DESIGN.md) §6 (v3 pricing revision 2026-08-18) + [`PRICING-DECISION-LOG.md`](./archive/2026-08-closed-sessions/PRICING-DECISION-LOG.md). This doc only addresses which features land at which tier and whether the jumps are defensible.
- **NOT a tier-rename.** The tier names (Free/Solo/Pro/Business/Corporate) are locked. Same for the 2-category split (Solo category / Team category).
- **NOT a refund policy change.** The "no refunds" policy is locked.
- **NOT a re-pricing exercise.** If the recommendations in §5 require new tier numbers or a new tier, that's a separate conversation. This doc only re-allocates features within the existing tier structure.

### 0.3 The 5 tiers (v3 pricing revision, 2026-08-18, from `DESIGN.md` §6)

| Tier | Price | Category | Users | Bids/mo | Customers | Contracts | Price profiles |
|---|---|---|---|---|---|---|---|
| **Free** | $0 | Solo | 1 | **10** (was 3) | **15** (was 5) | 0 | 1 |
| **Solo** | **$19/mo** (was $24) | Solo | **up to 2** (was 1) | 25 | 20 | **5** (was 1) | 1 |
| **Pro** | **$39/mo** (was $59) | Solo | up to 5 | 75 | 50 | 50 | 3 |
| **Business** | **$69/mo** (was $99) | Team | up to 20 | 200 | 150 | 250 | 20 |
| **Corporate** | **$119/mo floor + $1.50/user beyond 100** (was $139/mo+) | Team | 100+ included | 500+ | 1,000+ | 1,000+ | 50+ |

The "+" floors for Corporate are the *minimums* included with the $119/mo base price (for the first 100 users). Beyond 100, every additional user is $1.50/mo — linear, no bulk discount. Real limits for bids/customers/contracts are negotiated per-org (sales conversation, not a self-serve toggle). See [`DESIGN.md`](./DESIGN.md) §6 + [`PRICING-DECISION-LOG.md`](./archive/2026-08-closed-sessions/PRICING-DECISION-LOG.md) for the v3 pricing rationale + cost analysis.

### 0.4 Lock-in posture

Once the user signs off on this doc, the tier-to-feature matrix and the customer role are locked. New feature discoveries mid-PR go into a follow-up issue, not into the active PR. The v0.7.10–v0.7.12 churn in `AGENTS.md` is the cautionary tale — every lesson in that file is in force for H0-H6 (which builds on the locked model from this doc).

---

## 1. The customer role (new auth context, third external user type)

### 1.1 The 3 external user types

| Type | In `members`? | Auth | Data scope | Auth doc |
|---|---|---|---|---|
| `member` (org user) | YES | better-auth session cookie `tidy_session` | Full org data (scoped by role via H0) | [`RBAC.md`](./RBAC.md) H0 |
| `service_provider` (H2) | NO | Session cookie `tidy_sp_session`, password | Assigned jobs only | [`DB-HARDEN.md`](./DB-HARDEN.md) H2 |
| **`customer` (NEW)** | **NO** | **Magic link + session cookie `tidy_customer_session`** | **Their own customer record + associated bids/invoices/messages** | **This doc §1** + [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) Phase 3 |

The customer is parallel to the service provider. Both are external user types with scoped access. Both have separate auth contexts (separate cookies, separate middleware). The differences are in the auth flow (magic link for customer, password for SP) and the data scope (customer sees their own service data, SP sees their assigned jobs).

### 1.2 The customer auth model

**Auth flow (per CUSTOMER-PORTAL.md Phase 3):**

1. The operator creates a `customers` row in their org (existing flow: `/app/customers/new`)
2. The operator (or the system, on creation) sends a "Set up your portal access" email to the customer's contact email
3. The customer clicks the link, lands on `/portal/onboard?token=...`
4. The customer confirms their name + sets a password (min 12 chars, complexity rules, captcha — uses the H1 surface)
5. The customer is redirected to `/portal/dashboard`
6. Subsequent logins: `/portal/login` (email) → magic link OR password → session cookie set → `/portal/dashboard`

**Why magic link AND password:**
- The customer might log in from a different device (their phone, the operator's tablet at a meeting). Magic link works without remembering a password.
- The customer might log in regularly (a property manager who manages 3 buildings). Password is faster.
- Both are supported. The customer picks at first login.

**The session:**
- Cookie: `tidy_customer_session` (vs. `tidy_session` for org users, `tidy_sp_session` for SPs)
- TTL: 30 days idle (vs. 14 days for org users, 7 days for SPs — the customer is a "casual" user, longer sessions reduce friction)
- Revocation: org admin can revoke a customer's portal access at any time (`PATCH /api/customers/:id/portal-access` sets `portalAccessEnabled=false`)

### 1.3 The customer data scope

**What the customer can see:**

- Their own customer record (name, address, contact info)
- Bids sent to them (by share token, before signing)
- Invoices addressed to them
- Service schedule (upcoming visits, past visits, crew assigned)
- Messages with the operator
- Their signed bid history

**What the customer CANNOT see:**

- The operator's other customers
- The operator's bid pricing for OTHER customers
- The operator's contract values
- The operator's team members
- The operator's settings
- ANY data scoped to a different `customerId`

**The data scope is implicit in the data model:** every portal query scopes to `customerId`, not to `orgId`. The middleware `requireCustomer` checks the session + looks up the customer + stashes `customerId` in context. The query helper is `queryForCustomer(env, customerId)` (parallel to `queryByOrg` from H4).

### 1.4 The customer middleware

```ts
// app/src/lib/portal-auth.ts (NEW — shipped with H7, see §1.5)

export const requireCustomer: MiddlewareHandler<{ Bindings: Env; Variables: { customer: CustomerSession } }> =
  async (c, next) => {
    const cookie = getCookie(c, 'tidy_customer_session');
    if (!cookie) {
      return c.json({ error: 'unauthorized', message: 'Sign in to the customer portal.' }, 401);
    }
    const session = await validateCustomerSession(c.env.DB, cookie);
    if (!session) {
      return c.json({ error: 'unauthorized', message: 'Session expired. Sign in again.' }, 401);
    }
    if (!session.portalAccessEnabled) {
      return c.json({ error: 'forbidden', message: 'Portal access disabled. Contact the operator.' }, 403);
    }
    c.set('customer', session);
    await next();
  };
```

### 1.5 Where the customer role ships

**CUSTOMER-PORTAL.md already covers the UI side** (Phases 1-5). What's MISSING from the doc is the **auth model** (the cookie, the middleware, the data scope, the role enumeration).

**Recommendation:** add a new phase to CUSTOMER-PORTAL.md — **Phase 0 (auth model)** — that ships the customer session + middleware + `queryForCustomer` helper. Phase 0 is H7 in the DB-HARDEN.md milestone. Phases 1-5 stay as they are (Phase 1 ships first, then 2, 3, 4, 5).

**H7 spec (to be added to DB-HARDEN.md after this doc is signed off):**
- The `customer_portal_sessions` table (per CUSTOMER-PORTAL.md Phase 3 §"Schema summary")
- The `requireCustomer` middleware
- The `queryForCustomer(env, customerId)` helper
- The `customer` capability list (implicit, not in the `can()` matrix)
- The `customer_portal_audit_log` table (per-request audit trail)
- The "set up portal access" email flow
- The portal-access-enabled flag on the `customers` table (1 line: `ALTER TABLE customers ADD COLUMN portalAccessEnabled INTEGER NOT NULL DEFAULT 0`)

**H7 effort:** ~3-5 days. Can ship in parallel with H1 (they don't depend on each other).

**H7 tier gate:** Corporate-only (per CUSTOMER-PORTAL.md Decision 4 — "v2+ ships Corporate-tier custom branding on the customer portal"). The customer portal is a Corporate-only feature. A Business operator's customers don't get portal access today (the operator can still share bid links + send invoices manually).

### 1.6 The customer capability list (implicit, not in the `can()` matrix)

The customer's capabilities are NOT in the `can(role, capability)` matrix from [`RBAC.md`](./RBAC.md) §1.4 — that matrix is for the 7 org roles. The customer's capabilities are implicit in the data model:

| Customer capability | What they can do | Implementation |
|---|---|---|
| View own customer record | Read their own row from `customers` | `queryForCustomer(env, customerId).where(eq(customers.id, customerId))` |
| View own bids | Read bids where `shareToken.email = customer.email` | Joins via `bidShareTokens` |
| Sign own bids | Write to `bidSignatures` (Phase 2) | The native e-sign flow |
| View own invoices | Read invoices where `customerId = customerId` | `queryForCustomer(env, customerId).from(invoices)` |
| Pay own invoices | Stripe Payment Link redirect | The pay button hits a pre-generated Stripe link |
| View own service schedule | Read `scheduleEntries` where `customerId = customerId` | `queryForCustomer(env, customerId).from(scheduleEntries)` |
| Send/receive messages | Write to `customerMessages` where `customerId = customerId` | Thread-based |
| Cannot see other customers | Blocked at query level (all queries scope to `customerId`) | The data model enforces it |

This is simpler than the `can()` matrix because the customer has exactly one role: "customer." There's no capability to assign — the data model enforces the scope.

---

## 2. Current tier-to-feature matrix (the audit)

This is the actual state of the code + the pricing doc, side by side. Each row is a feature. The "Code" column shows which tier gate is in the route (e.g. `requireTier('corporate')`). The "Pricing" column shows which tier the pricing doc says has the feature.

### 2.1 The matrix (current state, 2026-08-18 — v3 pricing revision applied)

| # | Feature | Free | Solo | Pro | Business | Corporate | Code gate | Pricing doc | Match? |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Customers (basic CRUD) | ✓ (15 max) | ✓ (20 max) | ✓ (50 max) | ✓ (150 max) | ✓ (1,000+ max) | `requireAuth` | All paid + Free | ✓ |
| 2 | Bids (basic CRUD) | ✓ (10/mo) | ✓ (25/mo) | ✓ (75/mo) | ✓ (200/mo) | ✓ (500+/mo) | `requireAuth` | All paid + Free | ✓ |
| 3 | Price profiles | 1 | 1 | 3 | 20 | 50+ | `requireAuth` | Per tier count | ✓ |
| 4 | Native e-sign | ✓ (1/bid) | ✓ (1/bid) | ✓ (1/bid) | ✓ (1/bid) | ✓ (1/bid) | Tied to bid count | All tiers | ✓ |
| 5 | Branded share link + view tracking | — | ✓ | ✓ | ✓ | ✓ | `requireTier('solo')` (implied via `hasTierAtLeast('solo')` in bid-send flow) | All paid tiers | ✓ |
| 6 | Bid-send email | — | ✓ | ✓ | ✓ | ✓ | Tied to share-link flow | All paid tiers | ✓ |
| 7 | Per-org `@tidyhq.app` email | — | ✓ | ✓ | ✓ | ✓ | Email service config | All paid tiers | ✓ |
| 8 | Own email domain (DKIM/SPF) | — | — | — | ✓ | ✓ | Per-org custom domain config | Business+ | ✓ |
| 9 | Recurring contracts | 0 | **5** (was 1) | 50 | 250 | 1,000+ | `requireTier('pro')` on contracts API | Per tier count | ✓ (fixed §3.3) |
| 10 | Recurring invoicing — manual | — | ✓ | ✓ | ✓ | ✓ | Tied to contract tier | All paid tiers | ✓ |
| 11 | Recurring invoicing — autopay | — | — | ✓ | ✓ | ✓ | Tied to Stripe + contract tier | Pro+ | ✓ |
| 12 | Better proposal tracking | — | ✓ | ✓ | ✓ | ✓ | `requireTier('solo')` (implied) | All paid tiers | ✓ |
| 13 | Owner's Dashboard — in-app | — | — | ✓ | ✓ | ✓ | Dashboard widget config | Pro+ | ✓ |
| 14 | Owner's Dashboard — morning email | — | ✓ | ✓ | ✓ | ✓ | Cron job, no gate | All paid tiers | ✓ |
| 15 | **AI drafting (LLM)** | — | — | ✓ | **✓** (was —) | ✓ | `isAiDraftingAvailableForTier()` | Pro+Business+Corporate | ✓ (fixed §3.1) |
| 16 | Customers comms (Phase 2+) | — | ✓ | ✓ | ✓ | ✓ | `hasTierAtLeast('solo')` | All paid tiers | ✓ |
| 17 | Bid chat (AI assistant) | — | ✓ | ✓ | ✓ | ✓ | `hasTierAtLeast('solo')` | All paid tiers | ✓ |
| 18 | Templates (re-engagement) | — | ✓ | ✓ | ✓ | ✓ | `hasTierAtLeast('solo')` | All paid tiers | ✓ |
| 19 | Crews | — | — | — | ✓ | ✓ | `requireTier('business')` (in `app-team-crews.ts:874`) | Business+ | ✓ |
| 20 | Dispatch | — | — | — | ✓ | ✓ | `requireTier('business')` (in `app-team-dispatch.ts:510`) | Business+ | ✓ |
| 21 | **Schedule Lite** | — | — | — | **✓** (was —) | ✓ | `requireTier('business')` (was `corporate`, fixed §3.2) | Business+ | ✓ (fixed §3.2) |
| 22 | Schedule Pro (advanced) | — | — | — | — | ✓ | `requireTier('corporate')` (in `schedule.ts:36`) | Corporate-only | ✓ |
| 23 | Timesheet | — | — | — | — | ✓ | `requireTier('corporate')` (in `timesheet.ts:217, 577`) | Corporate-only | ✓ |
| 24 | Service provider model (H2) | — | — | — | — | ✓ | TBD (H2 not started) | Implied Corporate | ✓ |
| 25 | MFA required (H1) | — | — | — | — | ✓ | TBD (H1 not started) | Corporate-only | ✓ |
| 26 | RBAC: manager, accountant, viewer (H0) | — | — | — | ✓ | ✓ | TBD (H0 not started) | Pro+ (Q0) | **GAP** (doc) |
| 27 | Audit log UI (H3) | — | — | — | ✓ | ✓ | TBD (H3 not started) | Admin+ role | ✓ |
| 28 | Realtime (H5) | ✓ (all tiers per Q5.1) | ✓ | ✓ | ✓ | ✓ | TBD (H5 not started) | All tiers | ✓ (fixed §3.5) |
| 29 | **Customer Portal Lite** | — | — | — | **✓** (was —) | ✓ | TBD (Phase 3 not started) | Business+ | ✓ (fixed §3.4) |
| 30 | Customer Portal Pro (branding) | — | — | — | — | ✓ | TBD (Phase 3 not started) | Corporate-only | ✓ |
| 31 | Custom branding (Phase 4) | — | — | — | — | ✓ | TBD (Phase 4 not started) | Corporate-only | ✓ |
| 32 | Public API (Phase 5) | — | — | — | — | ✓ | TBD (Phase 5 not started) | Corporate-only | ✓ |
| 33 | OIDC SSO (H1) | ✓ | ✓ | ✓ | ✓ | ✓ | TBD (H1 not started) | All tiers | ✓ |
| 34 | SAML SSO (CF Access proxy) | — | — | — | — | ✓ | TBD (CF Access not started) | Corporate-only (Q8.1) | ✓ |
| 35 | White-glove onboarding | — | — | — | ✓ | ✓ + CSM | N/A (concierge flow) | Business+ | ✓ |
| 36 | Concierge support | — | 24h M-F | priority | priority | dedicated + named | N/A | All paid | ✓ |
| 37 | **Per-user overage** (v3, 2026-08-18) | n/a | n/a | n/a | n/a | **$1.50/user beyond 100, linear, no bulk discount** | TBD (Stripe metered) | Corporate overage section | **GAP** (Stripe metered) |
| 38 | **Free tier expansion** (v3, 2026-08-18) | **10 bids/mo + 15 customers** (was 3+5) | n/a | n/a | n/a | n/a | TBD (`requireAuth` cap update) | v3 pricing revision | **GAP** (code) |
| 39 | **Solo users** (v3, 2026-08-18) | n/a | **up to 2** (was 1) | n/a | n/a | n/a | TBD (members insert cap) | v3 pricing revision | **GAP** (code) |
| 40 | **`free_tier_override`** (v3, 2026-08-18) | n/a | n/a | n/a | n/a | n/a | TBD (schema column + migration) | v3 pricing revision | **GAP** (code) |

**The 5 originally-flagged GAPs (rows where code doesn't match pricing, or pricing is unclear) — 4 of 5 fixed in the v3 pricing revision (2026-08-18):**

- **Row 15 — AI drafting:** Pricing says "Pro+Corporate" (Business excluded). **FIXED in v3**: Business now gets AI. Code (`isAiDraftingAvailableForTier`) needs to be updated to include Business. See §3.1.
- **Row 21 — Schedule:** **FIXED in v3**: Schedule Lite now on Business+. Code (`requireTier('corporate')` → `requireTier('business')` in `schedule.ts:36`) needs to be updated. See §3.2.
- **Row 25 — RBAC manager/accountant/viewer:** Doc GAP (no production code yet). When H0 ships, Business + Corporate get the new roles. The H0 spec says "Pro+" — so Business + Corporate. **No code fix needed; this is a doc cleanup that will resolve when H0 lands.** See §3.5.
- **Row 27 — Realtime:** Q5.1 in DB-HARDEN locked: "free for all." **DOC FIXED in v3**: All tiers get Realtime. See §3.5.
- **Row 28 — Customer portal:** **FIXED in v3**: Customer Portal Lite now on Business+. Customer Portal Pro (branding) still Corporate-only. See §3.4.

**The 4 v3 GAPs that still need code work (post-deferral):**

- **Row 37 — Per-user overage ($1.50/user beyond 100):** Marketing copy is locked, but the Stripe metered billing + the D1 usage tracking are not built. ~1 day of work. See [`DESIGN.md`](./DESIGN.md) §6.3.
- **Row 38 — Free tier expansion (10 bids/mo + 15 customers):** ~~Marketing copy + DESIGN.md are locked. The `requireAuth` cap needs to be updated in code.~~ **FIXED 2026-08-19.** `app/src/lib/tier-limits.ts:TIER_CAPS` + `enforceTierCap` wired into `POST /api/bids` + `POST /api/customers` + `POST /api/invites/:token/accept`. 9 pin tests in `tier-limits.test.ts`.
- **Row 39 — Solo users (up to 2):** ~~Marketing copy + DESIGN.md are locked. The members insert cap needs to be updated.~~ **FIXED 2026-08-19.** `enforceTierCap` wired into `POST /api/invites/:token/accept` (the team.ts accept path). Counts `type='office'` members; crew members (Business+ only) are separately tier-gated.
- **Row 40 — `free_tier_override` mechanism:** ~~Marketing copy + DESIGN.md are locked.~~ **FIXED 2026-08-18** (migration 0069). `effectiveTier()` + `getOrgEffectiveTier()` in `app/src/lib/auth-middleware.ts`. `requireTier` updated 2026-08-19 to use the effective tier so orgs with an override get the right gate.

---

## 2.3 The "per-org-required" pattern (locked 2026-08-19)

**Per the author direction 2026-08-19:** strict-policy features
(photos required, GPS required, MFA exemption for test accounts,
future strict policies) use a **per-org opt-in pattern** rather
than a tier-gated one. The pattern:

- Each strict-policy feature has a boolean toggle in
  `organizations.features` (JSON column, migration 0070). Default
  `false` (feature is AVAILABLE but not REQUIRED).
- Owner/admin flips the toggle via `/app/team/settings` (the new
  page in M3.5 §5.3).
- The route layer reads the toggle + enforces accordingly.

**Why this pattern is the right default:**

1. **The TidySuite test account can test Corporate features without
   SAML or 2FA.** The `mfa_exempt` flag (set by migration 0070
   on Tidy Demo Cleaning Co.) lets the test account be Corporate
   without the 2FA gate firing. Per the 2026-08-17 SAML/SSO
   hard-rule in agent memory, this is the right posture — features
   are available, but no real customer accidentally enables SSO on
   a production domain.

2. **Real customers opt in when they're ready.** A small operator
   on Business doesn't want to force photos on their 1-person crew.
   Once they hire 3+ crews, they flip the toggle. The UX is friendly
   by default; the strict UX is one click away in Team Settings.

3. **Forward-compat.** New strict-policy features are a config +
   a route-layer check, not a schema migration + a tier change.

**The pattern does NOT apply to:**

- **The 2FA gate itself** — the `isMfaRequiredForOrg()` check on
  natural tier is a security control, not a UX one. The
  `mfa_exempt` flag is the per-org opt-out for special cases
  (test accounts, enterprise contracts).
- **Tier-gated features** (the `requireTier()` calls in §2.2) —
  these are billing decisions (Solo gets bidding, Business gets
  field-ops). The tier IS the gate; no per-org opt-in.
- **Resource caps** (`enforceTierCap` on bids/customers/users) —
  these are billing decisions (count of paid resources). The tier
  IS the cap; no per-org opt-in.

**Distinction:** the per-org-required pattern is for FEATURES
(photos, GPS, lead-only) where enforcement is a UX choice. The
tier-gating pattern is for RESOURCES (customers, bids, users)
where the cap is a billing decision.

---

## 2.4 The "show-but-greyed-out" UX pattern (locked 2026-08-19)

**Per the author direction 2026-08-19:** every Team Settings toggle
is **visible to every tier** but rendered as **greyed out / opaque**
for tiers below Business. The cursor changes to "not-allowed" on
hover; a click triggers an upgrade modal.

**Why this pattern:**

1. **Solo + Pro users see WHAT they're missing.** The toggle
   exists; the price to enable it is the upsell. Hiding the toggle
   entirely (e.g. via a 402 on the page) leaves users wondering
   "does this product even do that?"
2. **The visual gate is paired with a route-layer gate.** A
   Solo/Pro user can't bypass the visual gate by hitting the API
   directly — the `PATCH /api/team/settings` endpoint requires
   `requireTier('business')` and returns 402 on hit. The greyed-
   out UI is the friendly surface; the route gate is the secure
   surface.
3. **One UI for all tiers.** The same Team Settings page renders
   for all tiers; the greyed-out style is the only difference.
   Lower code, lower maintenance, lower confusion.

**Implementation:**

- The page render checks the org's effective tier. If `business` or
  `corporate`, render the full UI. If `solo`/`pro`/`free`, render
  the same UI but with `data-locked="true"` + the greyed-out
  classes. The toggle is in the DOM but `pointer-events: none`.
- The upgrade modal fires on click. It links to `/app/billing?from=team-settings`
  with the deep-link back after upgrade.
- The route layer (`/api/team/settings` PATCH) checks
  `requireTier('business')` — the actual security gate. The UI
  is just the friendly surface.

**The pattern is a Tidy design rule going forward (per user
direction 2026-08-19):** every feature behind a `requireTier` gate
gets the "show-but-greyed-out" treatment on the UI side. Solo/Pro
users see the full product map; they just can't use the parts
they haven't paid for.

---

## 2.5 The org-features module (canonical reference)

- **Schema:** `organizations.features` (JSON, NOT NULL, default
  `'{}'`). Migration 0070 (2026-08-19).
- **Type:** `OrgFeatures` in `app/src/lib/org-features.ts`.
- **Validator:** `validateOrgFeatures(input)` — strips unknown
  keys, rejects non-boolean values, throws on invalid kinds.
- **Parser:** `safeParseOrgFeatures(raw)` — handles both string
  (unparsed) + object (Drizzle's `mode: 'json'`) shapes.
- **Reader:** `getOrgFeatures(db, orgId)` — DB read + parse in
  one helper.
- **Known keys (locked 2026-08-19):**
  - `mfa_exempt` — bypass 2FA gate (used for test accounts).
  - `photos_required` — block clock-out until photos uploaded.
  - `photos_required_kinds` — sub-toggle: 'before' | 'after' | 'both'.
  - `gps_required` — block clock-in on GPS failure.
  - `clock_in_lead_only` — only `role='lead'` crew can clock in.
- **Forward-compat:** new flags are a config + a code change,
  not a schema migration. The validator strips unknown keys so
  an old client sending a new flag is silently dropped (not
  rejected).

The M3.5 build adds the route-layer enforcement for `photos_required`,
`gps_required`, and `clock_in_lead_only`. M3.5 §5.3 adds the
Team Settings UI. The `mfa_exempt` enforcement is already in
production (this PR, 2026-08-19).

### 2.2 The 10 `requireTier` call sites in the code

| Route | Gate | Action | Feature |
|---|---|---|---|
| `schedule.ts:37` | `requireTier('business')` | All schedule routes | Row 21 (FIXED 2026-08-19; was `corporate` per v3 pricing) |
| `crew.ts:88` | `requireTier('corporate')` | POST /api/crew/invite | Row 23 (H2) |
| `crew.ts:567` | `requireTier('corporate')` | POST /api/crew/force-clock-in | Row 23 (H2) |
| `app-team-dispatch.ts:510` | `requireTier('business')` | Dispatch API | Row 20 |
| `app-team-crews.ts:874` | `requireTier('business')` | Crews API | Row 19 |
| `api-contracts.ts:41` | `requireTier('pro')` | All contracts API | Row 9 |
| `app-customers-contracts.ts:190` | `hasTierAtLeast('pro')` | Contracts UI | Row 9 |
| `app-prospects-comms.ts:306` | `hasTierAtLeast('solo')` | Prospects comms | Row 16 |
| `app-customers-comms.ts:305` | `hasTierAtLeast('solo')` | Customers comms | Row 16 |
| `app-prospects-templates.ts:296` | `hasTierAtLeast('solo')` | Re-engagement templates | Row 18 |
| `app-bid-chat.ts:263` | `hasTierAtLeast('solo')` | Bid chat | Row 17 |
| `app-bid-generator.ts:62` | `hasTierAtLeast('solo')` | Bid generator | Row 2 (implied) |
| `app-customers-schedule.ts:448` | `hasTierAtLeast('corporate')` | Customer schedule view | Row 21 (GAP) |
| `timesheet.ts:217, 577` | `hasTierAtLeast('corporate')` | Timesheet | Row 22 |

(That's 14 call sites, not 10 — the 10 was an undercount from my earlier read. **Note for §3: 4 of these gates are on `corporate` features that might need to land on Business too.**)

---

## 3. The gaps (12 specific issues to fix before launch)

### 3.1 GAP-1: AI drafting excludes Business

**The issue:** Per the pricing doc, AI drafting is "Pro + Corporate" — Business is excluded. A Business operator sending 200 bids/mo would benefit from AI more than a Pro operator sending 75. The exclusion looks like a pricing-doc error, not a deliberate decision.

**The fix:** Make AI drafting a **Pro + Business + Corporate** feature. Free and Solo are excluded (the doc says they don't have AI; that part is right — small operators send fewer bids and don't need AI drafting).

**The code change:** `app/src/lib/usage-events.ts:isAiDraftingAvailableForTier()`:
```ts
// CURRENT:
export function isAiDraftingAvailableForTier(tier) {
  return tier === 'pro' || tier === 'corporate';
}
// FIXED:
export function isAiDraftingAvailableForTier(tier) {
  return tier === 'pro' || tier === 'business' || tier === 'corporate';
}
```

**Marketing impact:** The pricing.html table gets a ✓ on Business for "AI drafting." Sales pitch to Business prospects: "200 bids/mo and AI helps you draft them all."

**The trade-off:** AI is metered (tied to bid count, per LLM-SHIFT-PLAN.md). Adding Business to the eligible tiers increases the LLM cost ceiling. But the bid count itself is the cap (Pro=75, Business=200, Corporate=500+), so a Business operator using 200 AI drafts in a month is bounded.

### 3.2 GAP-2: Schedule is Corporate-only (no Business lite)

**The issue:** A Business operator with 20 users and 150 customers has dispatch + crews (Business features) but no scheduling. Today, scheduling is Corporate-only (per `requireTier('corporate')` in `schedule.ts:36` and `app-customers-schedule.ts:448`). A Business operator wants to schedule recurring service visits, manage timesheets, and plan crew availability — that's the natural next step after they get crews + dispatch.

**The fix:** Split Schedule into "Schedule Lite" (Business+) and "Schedule Pro" (Corporate-only).

| Schedule feature | Business+ | Corporate-only |
|---|---|---|
| Calendar view of upcoming visits | ✓ | ✓ |
| Per-customer recurring schedule (weekly, bi-weekly, monthly) | ✓ | ✓ |
| Crew assignment to visits | ✓ | ✓ |
| **Schedule optimization (auto-suggest crew assignments based on zip + availability)** | — | ✓ |
| **Route planning (minimize drive time between visits)** | — | ✓ |
| **Schedule templates (apply a template to N customers at once)** | — | ✓ |

**The code change:** `app/src/routes/schedule.ts:36` changes from `requireTier('corporate')` to `requireTier('business')`. The "Schedule Pro" features get a new gate: `requireCapability('schedule.optimize')` (per the H0 capability matrix).

**Marketing impact:** Business gets a "scheduling" feature that's missing today. The Pro → Business jump ($40/mo) now includes crews + dispatch + schedule lite, which is a real capability jump, not just volume.

### 3.3 GAP-3: Solo "1 contract" cap is too low

**The issue:** A Solo operator with 25 bids/mo can sign up to 25 customers. But the Solo tier allows only **1 recurring contract**. Even a 1-person cleaning business typically has 3-5 recurring clients. The 1-contract cap forces a Solo operator to upgrade to Pro ($35/mo more) for what is, functionally, a single feature unlock.

**The fix:** Raise the Solo contract cap from **1 to 5**. Still pushes the operator to Pro for 6+ contracts, but the 5-contract cap makes Solo viable for a real (small) cleaning business.

**The code change:** The contract cap is enforced in the contracts API (likely a `count(*) >= tier_cap` check). Update the cap for `solo` from 1 to 5.

**Marketing impact:** Solo is now usable for a solo operator with 5 recurring clients (which is the typical "I'm a one-person operation with a few steady customers" use case). Pro still gets 50 contracts (10x more), which is the upgrade driver.

**The trade-off:** A Solo operator at 5 contracts + 25 bids/mo + 20 customers is getting real value. The Pro tier's "50 contracts" is still a 10x upgrade, so the Pro push is intact.

### 3.4 GAP-4: Customer portal is Corporate-only (no Business lite)

**The issue:** CUSTOMER-PORTAL.md Phase 3 (the authenticated portal) is Corporate-only. A Business operator with 150 customers also benefits from a customer portal — they have many customers, the manual "send email → customer pays" workflow is operationally painful at scale.

**The fix:** Split the customer portal into "Portal Lite" (Business+) and "Portal Pro" (Corporate-only).

| Portal feature | Business+ | Corporate-only |
|---|---|---|
| Magic-link or password login | ✓ | ✓ |
| View bids (read-only, sign via share token) | ✓ | ✓ |
| View invoices + pay via Stripe Payment Link | ✓ | ✓ |
| View service schedule | ✓ | ✓ |
| Message thread with operator | ✓ | ✓ |
| **Custom branding (logo, colors, wording)** | — | ✓ (Phase 4) |
| **.html template drop (sandboxed iframe)** | — | ✓ (Phase 4) |
| **Public API (REST + webhooks)** | — | ✓ (Phase 5) |
| **SAML SSO via Cloudflare Access** | — | ✓ (Q8.1) |

**The code change:** The portal access gate moves from `requireTier('corporate')` to `requireTier('business')`. The custom branding + API + SAML stay gated to Corporate (their existing gates).

**Marketing impact:** Business gets a customer portal (a real product feature, not just volume). Corporate gets the full kit (branding + API + SAML) for the "enterprise" sales motion.

### 3.5 GAP-5: Realtime should be all tiers (doc cleanup)

**The issue:** Q5.1 in DB-HARDEN.md locked: "Realtime is free for all tiers." But the table in §2.1 (this doc) labeled Realtime as "Corporate-only." That's a doc inconsistency.

**The fix:** Update the §2.1 table to label Realtime as "All tiers." No code change — `isRealtimeAvailableForTier()` doesn't exist yet (H5 is not started). When H5 ships, the gate is `requireAuth` (any logged-in user).

**Marketing impact:** Realtime is a "feels modern" feature, available across all tiers. No tier-based pricing — it's part of the base product.

### 3.6 GAP-6: Solo "1 user" cap blocks solo operators with a partner

**The issue:** A Solo operator with an occasional helper (assistant, partner, spouse) can't invite them to Tidy. The Solo tier caps at 1 user. The "I'm solo + my partner helps with bids on weekends" use case is real.

**The fix:** Raise the Solo user cap from **1 to 2**. The 2-user cap is enough for the solo+partner use case; 3+ users is a team (Pro territory).

**The code change:** The user cap is enforced at the `members` table insert (likely a `count(*) >= tier_cap` check). Update the cap for `solo` from 1 to 2.

**Marketing impact:** Solo is now usable for a 2-person operation. Pro (up to 5 users) still has 2.5x the headroom.

### 3.7 GAP-7: AI metering cap is "tied to bid count" but what if the bid count is hit mid-month?

**The issue:** Per LLM-SHIFT-PLAN.md, AI is metered by bid count: Pro=75, Business=200, Corporate=500+. But what happens if the operator hits the bid cap mid-month and still wants to use AI on existing bids? Today's code: `getLlmUsageThisMonth()` returns `remaining = max(0, limit - used)`. The button hides. The operator can't draft.

**The fix:** AI usage is tied to the BID count, not a separate cap. Once the bid is created, AI drafting on that bid is allowed regardless of monthly bid count. The cap is on the NUMBER of AI drafts per month, not on whether the bid exists. Today: tied to bid count (per LLM-SHIFT-PLAN.md). **Confirm with user: is the cap "75 AI drafts per month on Pro" or "75 bids per month, AI free on each"?** The doc says the latter. The code says the former. This is a real product question.

**Recommended fix:** AI drafts = a per-month allowance separate from bid count. Pro=75, Business=200, Corporate=500+. This decouples AI usage from bid count and gives the operator predictable AI cost.

**Marketing impact:** "75 AI drafts per month" is a clean, marketable number. "AI tied to bid count" is confusing.

### 3.8 GAP-8: Concierge support SLAs are vague

**The issue:** The pricing doc says:
- Solo: "24h M-F"
- Pro: "priority"
- Business: "priority"
- Corporate: "dedicated + named"

What does "24h M-F" mean? Email response? Phone? Chat? What does "priority" mean — priority over whom? What does "dedicated + named" mean — a CSM you have a Zoom with?

**The fix:** Lock concrete SLAs.

| Tier | Support channel | Response time | Named contact |
|---|---|---|---|
| Solo | Email | 24h business hours (M-F 9am-6pm ET) | No |
| Pro | Email + chat | 4h business hours | No |
| Business | Email + chat + phone | 1h business hours | Shared CSM team |
| Corporate | Email + chat + phone + Zoom | 30 min, 24/7 | Dedicated named CSM |

**The code change:** The support tier is metadata on the org record (already exists as `supportTier` or similar). The new SLAs are enforced in the support ticket routing logic. Mostly a marketing + ops change, not a code change.

**Marketing impact:** Concrete SLAs are easier to sell. "24h email response" is clearer than "24h M-F" (which is the same thing, but the "M-F" implies a 72h weekend delay that isn't explicitly stated).

### 3.9 GAP-9: The "package deals" row in Corporate says "request only"

**The issue:** Per the pricing doc, Corporate has "Package deals — request only." What does that mean? The reader doesn't know.

**The fix:** Either remove the row (if "package deals" isn't a real feature) or define it. Recommendation: **remove the row** — "package deals" is too vague to be a real feature. If the operator wants custom pricing, they email sales (the concierge channel). The "request only" language is unnecessary.

### 3.10 GAP-10: "Concierge support" is mentioned but no concrete feature

**The issue:** The pricing doc has "Concierge support — 24h M-F" on Solo, "priority" on Pro/Business, "dedicated + named" on Corporate. But "concierge" is also referenced in `app/src/lib/usage-events.ts` (the "concierge tickets" table) and `app/src/lib/crm.ts` (the "notifyWhiteGloveSignup" function). So "concierge" exists in the code but isn't a marketable product feature.

**The fix:** Define "Concierge support" concretely. The "concierge" is the Tidy team's white-glove onboarding + support for paid tiers. Already exists (the `conciergeTickets` table). The marketing copy should match the implementation. Recommendation: **rename "Concierge support" to "Onboarding + support"** for clarity, then the tier breakdown per §3.8.

### 3.11 GAP-11: The Pro → Business jump is "volume not capability"

**The issue:** Pro → Business is $40/mo. The new features are crews + dispatch + own email domain. The volume increases (75→200 bids, 50→150 customers, 1→20 users). **A Pro operator considering Business gets volume, not capability.** That might be a sales objection — "I'm already at 75 bids, why do I need 200?"

**The fix:** Per §3.2 (Schedule Lite) + §3.4 (Customer Portal Lite), Business gets 2 new capabilities (scheduling + customer portal). The $40 jump now includes:
- Crews + dispatch (existing Business features)
- Own email domain (existing Business feature)
- **Schedule Lite (NEW)**
- **Customer Portal Lite (NEW)**

That's 4 capability additions for $40, not 3. The pitch is cleaner: "Business gives you everything Pro has, plus the operational surface (crews, dispatch, schedule) and the customer surface (portal)."

### 3.12 GAP-12: No "team trial" option for Business specifically

**The issue:** The trial structure is "Solo → Pro" or "Team → Corporate." A team operator considering Business can't evaluate it specifically — the trial unlocks everything, and the conversion moment isn't sharp.

**The fix:** Option A — **add a "Business trial" option** (3rd trial path: "I'm a small team"). The trial unlocks Business for 14 days; on conversion, the user lands on Business ($69) or upgrades to Corporate ($119) for the additional features.

**Option B — leave as-is** and let the existing "Team → Corporate" trial cover Business too (the trial unlocks everything; the user can downgrade to Business on conversion). The conversion moment is fuzzier but the trial surface is broader.

**Recommendation:** **Option B (leave as-is).** The trial is a discovery surface, not a commitment moment. The 3-tier decision (Business vs. Corporate) happens after the trial, with the user seeing both.

---

## 4. Pricing jump analysis (are the jumps worth it?)

### 4.1 The 4 paid jumps (v3 pricing revision, 2026-08-18)

| Jump | $ | What's added | Verdict |
|---|---|---|---|
| **Free → Solo** | $19 | +25 bids/mo, +5 customers, +5 contracts, +branded share links, +bid-send email, +morning email, +24h support, +1 more user (1 → 2) | **Worth it.** $19 is cheap; the manual invoicing + branded links alone justify it for any paying customer. |
| **Solo → Pro** | $20 | +50 bids/mo, +30 customers, +45 contracts, +2 price profiles, +AI, +autopay, +dashboard, +priority support, +3 more users (2 → 5) | **Worth it.** AI + autopay + dashboard are real capabilities, not just volume. The 50-contract cap is the upgrade driver for any Solo operator with 2+ recurring clients. |
| **Pro → Business** | $30 | +125 bids/mo, +100 customers, +200 contracts, +17 price profiles, +crews, +dispatch, +own email domain, +white-glove onboarding, +Schedule Lite, +Customer Portal Lite, +AI on every bid, +15 more users (5 → 20) | **Worth it.** After the 12 TIER-AUDIT fixes, the $30 jump is volume + 6 capabilities (crews, dispatch, own domain, schedule lite, portal lite, AI). The pitch is clean. |
| **Business → Corporate** | $50+ | +300+ bids/mo, +850+ customers, +750+ contracts, +30+ price profiles, +MFA, +OIDC, +SAML, +customer portal pro, +custom branding, +public API, +dedicated CSM, +100+ users included ($1.50/user beyond 100) | **Absolutely worth it.** $50+ gets the full enterprise kit. The per-user overage is the safety valve for the 1,000+ user orgs. |

### 4.2 The "feature spread" per jump (v3, 2026-08-18)

| Jump | New features | New volume | Spread |
|---|---|---|---|
| Free → Solo | 6 features (manual invoicing, branded share, bid-send email, morning email, per-org @tidyhq.app, support) | +15 bids/mo, +5 customers, +5 contracts, +1 user | **Heavy on features, light on volume.** |
| Solo → Pro | 4 features (AI, autopay, dashboard, 1 more user) | +50 bids/mo, +30 customers, +45 contracts, +2 price profiles, +3 users | **Heavy on volume, medium on features.** |
| Pro → Business | 6 features (crews, dispatch, own email domain, Schedule Lite, Customer Portal Lite, AI on every bid) | +125 bids/mo, +100 customers, +200 contracts, +17 price profiles, +15 users | **Heavy on features, light on volume.** ← FIXED in v3 |
| Business → Corporate | 9 features (MFA, SAML, portal pro, custom branding, API, dedicated CSM, more) | +300+ bids/mo, +850+ customers, +750+ contracts, +80+ users, +$1.50/user beyond 100 | **Heavy on features, light on volume.** |

**The Pro → Business jump is fixed in v3.** Adding Schedule Lite + Customer Portal Lite + AI on every bid + 15 more users moves the $30 jump from "volume only" to "volume + 6 capabilities." The 4 paid jumps are all feature-led.

### 4.3 The recommendation (v3, 2026-08-18)

After applying the v3 pricing revision + the 12 TIER-AUDIT fixes:

| Jump | $ | New features | Spread | Verdict |
|---|---|---|---|---|
| Free → Solo | **$19** | 6 | Features | Worth it (no change) |
| Solo → Pro | **$20** | 4 + 1 more user | Mixed | Worth it |
| Pro → Business | **$30** | 6 (crews, dispatch, email, schedule lite, portal lite, AI) | Features | Worth it ← FIXED |
| Business → Corporate | **$50+** (linear per user beyond 100) | 9 | Features | Worth it (no change) |

The 4 paid jumps are all feature-led and all $19-$30. The pricing is the most aggressive fair pricing in janitorial SaaS. Per the v3 rationale: "margin cap at 2-2.5x of cost on every paid tier, per-user overage is linear with no bulk discount."

---

## 5. Recommendations (concrete fixes for the 12 gaps)

| # | Gap | Fix | Code change | Marketing change | Effort |
|---|---|---|---|---|---|
| 3.1 | AI excludes Business | Add Business to AI tiers | `isAiDraftingAvailableForTier()` in `usage-events.ts` | Update `pricing.html` table | 1 line of code |
| 3.2 | Schedule is Corporate-only | Add Schedule Lite to Business | `requireTier('corporate')` → `requireTier('business')` in `schedule.ts` | Add "Schedule Lite" to Business row | 1 line + Schedule Pro feature gate |
| 3.3 | Solo "1 contract" cap | Raise to 5 | Contract cap in contracts API | Update `pricing.html` Solo row | 1 line of code |
| 3.4 | Customer portal is Corporate-only | Add Portal Lite to Business | Portal access gate from `corporate` to `business` | Update `pricing.html` Business row | 1 line + Portal Pro gate |
| 3.5 | Realtime doc inconsistency | Update doc | None (H5 not started) | Update TIER-AUDIT.md table | 0 |
| 3.6 | Solo "1 user" cap | Raise to 2 | User cap in members insert | Update `pricing.html` Solo row | 1 line of code |
| 3.7 | AI metering cap is unclear | Decouple AI from bid count | `getLlmUsageThisMonth()` separate cap | Marketing: "75 AI drafts/mo on Pro" | 1 file refactor |
| 3.8 | Concierge SLAs are vague | Lock concrete SLAs | Support tier metadata + ticket routing | Update `pricing.html` FAQ | Marketing + ops |
| 3.9 | "Package deals" row is vague | Remove the row | None | Update `pricing.html` | 0 |
| 3.10 | "Concierge support" naming | Rename to "Onboarding + support" | None (it's just marketing copy) | Update `pricing.html` | 0 |
| 3.11 | Pro → Business is volume not features | Per §3.2 + §3.4 (already covered) | Same as above | Same as above | Same as above |
| 3.12 | No "Business trial" option | Leave as-is (Option B) | None | None | 0 |

**Total effort:** ~1 week of code changes (mostly 1-line fixes + the Schedule Pro / Portal Pro feature gates). Plus marketing copy updates to `pricing.html` + the FAQ.

**Priority order:**
1. **§3.1 (AI on Business)** — high-impact, 1-line fix, no risk
2. **§3.2 (Schedule Lite on Business)** — high-impact, fixes the volume-not-capability gap
3. **§3.4 (Customer Portal Lite on Business)** — high-impact, real product surface
4. **§3.3 (Solo contract cap to 5)** — small but meaningful, makes Solo usable
5. **§3.6 (Solo user cap to 2)** — small but meaningful, makes Solo usable for 2-person shops
6. **§3.7 (AI metering cap)** — needs user confirmation on the intent
7. **§3.8, §3.9, §3.10** — marketing copy, not code
8. **§3.5, §3.12** — doc updates, no code

---

## 6. Open questions (locked at doc sign-off)

| # | Question | Default | Locked by |
|---|---|---|---|
| T1 | §3.1 — Add AI to Business, or remove from Pro (only Corporate gets AI)? | **LOCKED 2026-08-15: Add to Business.** The "AI on Pro only" exclusion is a pricing-doc error. | User |
| T2 | §3.2 — Add Schedule Lite to Business, or keep Schedule as Corporate-only? | **LOCKED 2026-08-15: Add Schedule Lite to Business.** Schedule Pro (auto-optimize, route planning) stays Corporate-only. | User |
| T3 | §3.3 — Raise Solo contract cap to 5, or keep at 1? | **LOCKED 2026-08-15: Raise to 5.** Solo is now usable for 1-2 person operations. | User |
| T4 | §3.4 — Add Customer Portal Lite to Business, or keep portal as Corporate-only? | **LOCKED 2026-08-15: Add Portal Lite to Business.** Custom branding + API + SAML stay Corporate-only. | User |
| T5 | §3.5 — Realtime should be all tiers (doc fix). | **LOCKED 2026-08-15: All tiers (Q5.1).** | User |
| T6 | §3.6 — Raise Solo user cap to 2, or keep at 1? | **LOCKED 2026-08-15: Raise to 2.** Solo is now usable for 2-person shops. | User |
| T7 | §3.7 — Decouple AI from bid count, or keep tied? | **LOCKED 2026-08-15: Decouple.** Pro=75, Business=200, Corporate=500+ AI drafts per month, separate from bid count. | User |
| T8 | §3.8 — Concrete support SLAs. | **LOCKED 2026-08-15: Solo=24h email M-F, Pro=4h email+chat, Business=1h email+chat+phone, Corporate=30min 24/7 with named CSM.** | User |
| T9 | §3.9 — Remove "Package deals" row? | **LOCKED 2026-08-15: Remove.** It's too vague. | User |
| T10 | §3.10 — Rename "Concierge support" to "Onboarding + support"? | **LOCKED 2026-08-15: Rename.** Matches the implementation. | User |
| T11 | §3.11 — Pro → Business is volume not features; fix per §3.2 + §3.4. | **LOCKED 2026-08-15: Fixed.** Schedule Lite + Portal Lite give Business 6 features for $40. | User |
| T12 | §3.12 — Add a "Business trial" option, or leave as-is? | **LOCKED 2026-08-15: Leave as-is (Option B).** The "Team → Corporate" trial covers Business. | User |

**Status: ALL 12 LOCKED 2026-08-15.** This doc is the canonical pre-launch tier-to-feature + customer role + pricing jump review. H0 (RBAC), H1 (login UX), H2 (SP model), H3 (audit log UI), H7 (customer role) all reference this doc for tier gates.

---

## 7. The H7 PR (customer role + portal auth)

**New PR — to be added to DB-HARDEN.md after this doc is signed off.**

**Scope (~3-5 days):**

- The `customer_portal_sessions` table
- The `customers.portalAccessEnabled` column (1 line ALTER)
- The `requireCustomer` middleware
- The `queryForCustomer(env, customerId)` helper
- The `customer_portal_audit_log` table
- The "set up portal access" email flow
- Cross-references to CUSTOMER-PORTAL.md Phase 3 (the UI side)

**Dependencies:** None. H7 ships in parallel with H1.

**Tier gate:** Corporate-only initially (per CUSTOMER-PORTAL.md Decision 4). After §3.4 fix, Business+ can opt in to the portal (lite version).

**Once H7 ships:**
- CUSTOMER-PORTAL.md Phase 3 starts the UI work (the portal pages)
- H0 (RBAC) doesn't need to know about the customer role — customers are a separate auth context
- H1 (login UX) can be extended to support customer-portal login if needed

---

## 8. Sign-off

This doc is the **last review before H0 (RBAC) starts.** Once the user signs off:
1. Update RBAC.md to add the customer role as a third external user type (with a cross-ref to this doc §1)
2. Update DB-HARDEN.md to add H7 (the customer role PR) to the PR table
3. Update CUSTOMER-PORTAL.md to add the auth model section (cross-ref to this doc §1.2-§1.5)
4. Update `app/public/pricing.html` with the 12 fixes from §3 + §4
5. Then H0 (RBAC) starts — the role matrix in RBAC.md §1.4 uses the locked tier-to-feature map from this doc
