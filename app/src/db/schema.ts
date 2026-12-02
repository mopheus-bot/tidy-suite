/**
 * Drizzle schema for Tidy v1.
 *
 * Sections:
 *   §A better-auth tables (user, session, account, verification)
 *   §B Tidy org + membership
 *   §C Bidding engine
 *   §D CRM
 *   §E Buildings / Areas
 *   §F Bids
 *   §G Invoicing
 *   §H Email + Audit log
 *
 * The better-auth tables (§A) are hand-written to match better-auth 1.x
 * Drizzle SQLite expectations exactly. See https://better-auth.com/docs/concepts/database
 *
 * Conventions:
 * - IDs are text (ULID-style). better-auth generates its own IDs for §A.
 * - All money is stored in cents (integer).
 * - All timestamps are unix epoch ms (D1 SQLite doesn't have native datetime).
 * - Soft-deletes are NOT in v1 (clean deletes; we have CSV export for backup).
 */

import { sqliteTable, text, integer, real, index, uniqueIndex, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

// ============================================================================
// Shared types
// ============================================================================

/**
 * v0.9.1 (§22) — onboarding cadence state. Stored as JSON on
 * `organizations.onboardingState`. Read on every dashboard load
 * and updated by the cron (idempotency) + the /api/onboarding/checklist
 * endpoint (user-driven collapse / manual mark).
 *
 * `checklist` is the 4-step in-app onboarding checklist:
 *   - customer: added their first customer
 *   - bid:     built their first draft bid
 *   - pdf:     generated a PDF
 *   - sent:    sent the bid (Solo+) OR printed and signed (Free)
 *
 * `emailsSent` is the cron idempotency record (epoch ms when each
 * email was last sent). A cron tick re-running within the same day
 * sees the timestamp and skips. Storing epoch ms (rather than just
 * a boolean) means we can also tell "we sent the day-3 email 4 days
 * ago and the operator is on day 7 now — don't re-send day-3 again."
 *
 * `collapsedAt` is the user-driven "I've seen this checklist, hide
 * it" timestamp. After day 14, the dashboard auto-collapses the
 * checklist; the operator can also collapse it manually any time.
 */
export type OnboardingChecklistKey = 'customer' | 'bid' | 'pdf' | 'sent';
export type OnboardingEmailKey = 'day3' | 'day7' | 'day14' | 'day7_checkin' | 'day30_checkin';
export type OnboardingState = {
  checklist: Partial<Record<OnboardingChecklistKey, boolean>>;
  emailsSent: Partial<Record<OnboardingEmailKey, number>>;
  collapsedAt: number | null;
};

export const EMPTY_ONBOARDING: OnboardingState = {
  checklist: {},
  emailsSent: {},
  collapsedAt: null,
};

// ============================================================================
// §A. better-auth core tables
// ============================================================================

export const user = sqliteTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
  image: text('image'),
  // Per-operator forwarding email. When the operator sends a
  // re-engage (or any other email) from Tidy, a copy is BCC'd to
  // this address so they have a record in their main inbox.
  // Nullable: operators without a forwarding email just skip the
  // BCC. See migration 0013 + lib/email.ts.
  forwardingEmail: text('forwarding_email'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' })
    .notNull()
    .default(sql`(unixepoch() * 1000)`),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
    .notNull()
    .default(sql`(unixepoch() * 1000)`),
  // v2 M2+ H1c (2026-08-15) — TOTP MFA flag. Managed by better-auth's
  // twoFactor plugin. Boolean (0/1 in SQLite). When true, the user
  // must complete a 6-digit TOTP challenge on every sign-in. For
  // Corporate-tier orgs, this is REQUIRED (see DB-HARDEN.md §1.12 +
  // `lib/auth-mfa.ts` `isMfaRequiredForOrg`). Optional for all other
  // tiers. See migration 0047_two_factor.sql.
  twoFactorEnabled: integer('two_factor_enabled', { mode: 'boolean' })
    .notNull()
    .default(false),
});

export const session = sqliteTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    token: text('token').notNull().unique(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (t) => ({
    userIdx: index('session_user_idx').on(t.userId),
  })
);

export const account = sqliteTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: integer('access_token_expires_at', { mode: 'timestamp_ms' }),
    refreshTokenExpiresAt: integer('refresh_token_expires_at', { mode: 'timestamp_ms' }),
    scope: text('scope'),
    password: text('password'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    userIdx: index('account_user_idx').on(t.userId),
    providerIdx: index('account_provider_idx').on(t.providerId, t.accountId),
  })
);

export const verification = sqliteTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    identifierIdx: index('verification_identifier_idx').on(t.identifier),
  })
);

/**
 * v2 M2+ H1a — auth_rate_limits.
 *
 * Per DB-HARDEN.md §1.3 (locked 2026-08-15): the rate-limit +
 * brute-force lockout bucket store for /api/auth/* endpoints.
 * See migrations/0046_auth_rate_limits.sql for the full design
 * rationale + the policy.
 *
 * Key format: '<action>:<scope>'
 *   - 'login:<email>'   — failed sign-in attempts (5 in 10 min → 15 min lock)
 *   - 'signup:<ip>'     — sign-up rate per IP (3 in 1 hour → 1 hour lock)
 *   - 'forget:<email>'  — forget-password rate per email (3 in 1 hour → 1 hour lock)
 *   - 'verify:<email>'  — email verification resend (H1b; deferred)
 *   - 'mfa:<userId>'    — failed TOTP attempts (H1c; deferred)
 *
 * NOT unique on `key` by design — the middleware does
 * SELECT-then-UPDATE-or-INSERT in a single transaction. The
 * auth_rate_limits_key_idx index covers the hot-path read.
 *
 * The auth middleware in lib/auth-rate-limit.ts owns all
 * read/write traffic on this table. No other module should
 * touch it directly.
 */
export const authRateLimits = sqliteTable(
  'auth_rate_limits',
  {
    id: text('id').primaryKey(),
    key: text('key').notNull(),
    attempts: integer('attempts').notNull().default(1),
    lockedUntil: integer('locked_until', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    keyIdx: index('auth_rate_limits_key_idx').on(t.key),
    lockedUntilIdx: index('auth_rate_limits_locked_until_idx').on(t.lockedUntil),
  })
);

/**
 * v2 M2+ H1c — twoFactor (TOTP MFA).
 *
 * Per DB-HARDEN.md §1.3 + §1.12 (locked 2026-08-15): better-auth's
 * `twoFactor` plugin manages this table. Each row is one user's
 * TOTP enrollment (or "no enrollment yet" — there's at most one
 * row per user).
 *
 * Columns mirror better-auth's twoFactor schema
 * (better-auth/dist/plugins/two-factor/schema.mjs):
 *   - secret: base32 TOTP secret. generated server-side, never
 *     returned to the client after enroll (better-auth's
 *     `returned: false`).
 *   - backupCodes: JSON array of bcrypt/scrypt-hashed one-time
 *     recovery codes. 10 codes by default.
 *   - userId: FK to user.id. The plugin's API is "one user, one
 *     TOTP enrollment" — re-enrolling overwrites the row.
 *   - verified: has the user confirmed the TOTP code? false during
 *     the pending-enroll window (between secret generation and
 *     the first valid code submission). Once verified, the user
 *     can sign in with TOTP.
 *   - failedVerificationCount: consecutive failed TOTP attempts.
 *     Resets to 0 on a successful verify. When it crosses the
 *     lockout threshold (5 per better-auth's accountLockout
 *     config), `lockedUntil` is set.
 *   - lockedUntil: epoch ms when the per-user TOTP lock expires.
 *     NULL = not locked.
 *
 * The `twoFactor_user_id_idx` index covers the per-user SELECT on
 * every verify attempt. The `twoFactor_locked_until_idx` index
 * covers the (deferred-to-H1.1) "show all currently locked users"
 * admin view + any future cron sweep of expired locks.
 *
 * Access: only better-auth's twoFactor plugin + the
 * `lib/auth-mfa.ts` helpers (`verifyRecoveryCode` for the
 * post-enroll backup-code regeneration path) touch this table.
 * No other module should write here directly.
 */
export const twoFactor = sqliteTable(
  'two_factor',
  {
    id: text('id').primaryKey(),
    secret: text('secret').notNull(),
    backupCodes: text('backup_codes').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    verified: integer('verified', { mode: 'boolean' }).notNull().default(true),
    failedVerificationCount: integer('failed_verification_count')
      .notNull()
      .default(0),
    lockedUntil: integer('locked_until', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    userIdIdx: index('two_factor_user_id_idx').on(t.userId),
    lockedUntilIdx: index('two_factor_locked_until_idx').on(t.lockedUntil),
  })
);

// ============================================================================
// §B. Organizations + memberships
// ============================================================================

export const organizations = sqliteTable('organizations', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  // The user who created the org (always the first owner).
  createdBy: text('created_by')
    .notNull()
    .references(() => user.id, { onDelete: 'restrict' }),
  // Stripe customer id, set on first successful checkout.
  stripeCustomerId: text('stripe_customer_id'),
  // v4.1 PR-B (PRICING-V4.md §11.4, 2026-08-21) — Stripe
  // metered subscription item ID for the $1.99/seat overage.
  // Created on `customer.subscription.created` webhook (the
  // `lib/stripe-metered.ts::ensureMeteredItem` helper).
  // Null until the org has an active subscription.
  stripeSubscriptionItemId: text('stripe_subscription_item_id'),
  // v2 M5 Stripe Connect MVP (2026-08-25) — the Stripe Connect
  // Express account (acct_xxx) for this org. Created via
  // POST /v1/accounts (type=express) when the org starts the
  // onboarding flow. Null until the org clicks "Connect Stripe" on
  // the Billing page. The route layer checks
  // `stripe_charges_enabled` (not just `stripe_account_id`) to
  // decide which Stripe account to route customer payments to.
  // See docs/M5-STRIPE-CONNECT.md §3.1.
  stripeAccountId: text('stripe_account_id'),
  // Derived from account.charges_enabled + account.payouts_enabled
  // + account.details_submitted on every account.updated webhook.
  // 'pending' = Account Link created but SMB hasn't finished KYC.
  // 'active' = charges_enabled + payouts_enabled + details_submitted.
  // 'restricted' = Stripe disabled some capability (KYC review,
  // compliance hold). The route layer blocks new invoice creation
  // when status != 'active'.
  stripeAccountStatus: text('stripe_account_status', {
    enum: ['pending', 'active', 'restricted', 'disabled'],
  })
    .notNull()
    .default('pending'),
  // The actual flag the route layer checks. Set on every
  // account.updated webhook from account.charges_enabled. When 0,
  // the existing platform-account flow is used as a fallback
  // (the org hasn't finished Connect onboarding). When 1, the
  // connected-account flow handles the customer payment.
  stripeChargesEnabled: integer('stripe_charges_enabled', { mode: 'boolean' })
    .notNull()
    .default(false),
  // From account.payouts_enabled. Surfaced on the Billing page so
  // the operator knows if their connected account can actually
  // receive funds. Stripe disables payouts while the SMB is under
  // review (most common cause: unverified SSN or bank account).
  stripePayoutsEnabled: integer('stripe_payouts_enabled', { mode: 'boolean' })
    .notNull()
    .default(false),
  // From account.details_submitted. The Account Link flow is
  // "complete" only when this flips to 1. Distinct from
  // stripe_charges_enabled because Stripe can mark details
  // submitted while keeping charges disabled (e.g. the SMB
  // submitted but Stripe's compliance review is still pending).
  stripeDetailsSubmitted: integer('stripe_details_submitted', { mode: 'boolean' })
    .notNull()
    .default(false),
  // Unix-ms timestamp of the first account.updated webhook where
  // stripe_charges_enabled flipped to 1. Surfaced on the Billing
  // page as "Connected since 2026-08-25" so the operator knows
  // when the migration to the connected-account flow happened.
  stripeConnectedAt: integer('stripe_connected_at', { mode: 'timestamp_ms' }),
  // Free-form settings JSON (currency, default price profile, etc.).
  settings: text('settings', { mode: 'json' }).$type<Record<string, unknown>>(),
  // v0.9.1 (§22) — onboarding cadence state. JSON blob:
  //   { checklist: { customer: bool, bid: bool, pdf: bool, sent: bool },
  //     emailsSent: { day3: number, day7: number, day14: number },
  //     collapsedAt: number | null }
  // - checklist: 4-step in-app onboarding checklist on /app/dashboard
  // - emailsSent: idempotency keys for the cron-sent day-3/7/14 emails
  //   (epoch ms when sent, so re-runs can detect without re-firing)
  // - collapsedAt: when the operator collapsed the checklist (after day
  //   14, the checklist auto-collapses into a "Help" link)
  // Why local JSON, not a separate table: 4 booleans + 3 timestamps per
  // org, queried once per dashboard load. The JSON is small enough to
  // read+parse in a single D1 row read. See migration 0021.
  onboardingState: text('onboarding_state', { mode: 'json' }).$type<OnboardingState | null>(),
  // Per-org email FROM address (v2 of the email architecture,
  // 2026-08-10). Format: "Name <email@domain>" or just "email@domain".
  // When set, every email Tidy sends on this org's behalf uses this
  // FROM. When null, falls back to env.RESEND_FROM. The org owner
  // is responsible for verifying their sending domain in Resend —
  // Tidy doesn't enforce it at write-time. See AGENTS.md §"Email
  // architecture" + migration 0014.
  emailFrom: text('email_from'),
  // Resend domain id (set when the operator registers a custom
  // domain via /app/org-settings). Used to poll
  // GET /domains/{id} for verification status. Nullable — most
  // orgs use the shared Resend free-tier sender and never set
  // this. See DESIGN.md §10a.4 + migration 0015.
  resendDomainId: text('resend_domain_id'),
  // Path 2 slug (DESIGN.md §10a.6, 2026-08-10). When set, the org's
  // email FROM is auto-derived as `{org.name} <hello@{slug}.tidy.app>`
  // (or whatever TIDY_MAIL_DOMAIN is set to). Requires Tidy to own
  // the apex domain with wildcard DKIM in Resend. Nullable +
  // unique across orgs (see migration 0016 for the partial unique
  // index — multiple NULLs allowed).
  mailSlug: text('mail_slug'),
  // Path 3 of the multi-tenant email architecture (DESIGN.md §10a.5,
  // 2026-08-10). Per-tenant Cloudflare: operator grants a scoped CF
  // API token, Tidy auto-adds Resend's DNS records to the operator's
  // zone. The token is AES-GCM encrypted at rest; key in env
  // TIDY_TENANT_SECRET_ENCRYPTION_KEY. Nullable — most orgs use
  // Path 1 (manual) or Path 2 (Tidy subdomain) and never set these.
  // See migration 0017.
  cfApiTokenEncrypted: text('cf_api_token_encrypted'),
  // The CF account id the verified token belongs to. Populated when
  // the token is first verified. Surfaced in the UI so the operator
  // can confirm "yes, this is my CF account." See migration 0017.
  cfAccountId: text('cf_account_id'),
  // The CF zone id for the operator's sending domain. Resolved when
  // Path 3 connects (GET /zones?name=X). Cached so we don't re-look-up
  // on every poll. See migration 0017.
  cfZoneId: text('cf_zone_id'),
  /**
   * v2 M2+ H7d.10 (2026-08-16) — per-org default tax rate in
   * basis points (e.g. 825 = 8.25%). Copied onto each new bid's
   * `tax_rate_bps` at create time. The bid is the source of truth
   * from then on; this column is just the default. Set via
   * `/app/org-settings` (owner-only). Migration 0055.
   */
  defaultTaxRateBps: integer('default_tax_rate_bps').notNull().default(0),
  // ──── v0.8 growth infra (week 7) ────
  // Tier the org is on. v0.9.1 (§6) adds 'solo' and 'pro' between
  // 'free' and 'business' for the new pricing model. The DB enum
  // accepts all five forward-compatibly; v1 code only ever writes
  // 'free' or 'business' (Solo/Pro ship with Stripe in PR C). All
  // new orgs start in 14-day `business` trial; on expiry, they
  // auto-fall-back to `free` unless converted.
  tier: text('tier', { enum: ['free', 'solo', 'pro', 'business', 'corporate'] }).notNull().default('free'),
  // v3 propagation (2026-08-18, per PRICING-DECISION-LOG.md): the
  // "lifetime tier" for internal TidySuite team accounts. When set, the
  // effective tier is the override (no billing, no tier-change logic
  // applies). Null = no override, use the natural `tier`. Per the
  // v3 plan, the demo org is lifetime Corporate + a collaborator's org is
  // lifetime Business — both via this column. The `effectiveTier()`
  // helper in `app/src/lib/auth-middleware.ts` reads this column.
  //
  // SECURITY NOTE: the 2FA gate (`requireMfaComplete`) checks the
  // NATURAL `tier` (not the effective tier). So setting an override
  // to 'corporate' does NOT force MFA — only setting the natural
  // `tier` to 'corporate' triggers the MFA requirement. a collaborator's org
  // is `tier='business'` (no MFA required) + `free_tier_override='business'`
  // (billing bypass). the demo org is `tier='corporate'` (MFA
  // required) + `free_tier_override='corporate'` (billing bypass).
  freeTierOverride: text('free_tier_override', {
    enum: ['free', 'solo', 'pro', 'business', 'corporate']
  }),
  // v3 strict-policy toggles (migration 0070, 2026-08-19). The
  // "per-org-required" pattern: strict-policy features (photos
  // required, GPS required, MFA exemption, future strict policies)
  // are AVAILABLE by default and can be REQUIRED per-org via a
  // toggle here. See `app/src/lib/org-features.ts` for the typed
  // shape + the validator. JSON column (not separate columns per
  // flag) for forward-compat: new flags are a config + a code
  // change, not a schema migration.
  //
  // Known keys (locked 2026-08-19):
  //   - mfa_exempt: true = the org bypasses the 2FA gate even on
  //     Corporate. Used for the TidySuite test org (Morgan's
  //     Cleaning Co.) so smoke tests don't need the temp-demote
  //     dance. Set by the migration's UPDATE.
  //   - photos_required, photos_required_kinds, gps_required,
  //     clock_in_lead_only: read by the M3.5 build. Default
  //     to false everywhere; opt-in per org.
  //
  // SECURITY: the 2FA exemption is the only flag that's set
  // at the migration level. The other flags are read by the
  // M3.5 build but their values default to false. A future
  // flag is added by: (a) add to KNOWN_KEYS in
  // `app/src/lib/org-features.ts`, (b) add the check in the
  // route layer, (c) add the UI toggle in Org Settings.
  features: text('features', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  // ISO epoch ms. Set on org creation to (now + 14 days). The cron job
  // expires the trial at this time, falling the org back to `free`.
  trialEndsAt: integer('trial_ends_at', { mode: 'timestamp_ms' }),
  // ISO epoch ms. Set when the org converts (manually by TidySuite until
  // Stripe lands, then via Stripe webhook). Null while in trial.
  trialConvertedAt: integer('trial_converted_at', { mode: 'timestamp_ms' }),
  // Who flipped the conversion switch. Useful for the TidySuite team
  // to track "this conversion came from a platform client engagement."
  convertedByUserId: text('converted_by_user_id').references(() => user.id, { onDelete: 'set null' }),
  // HubSpot CRM contact id for this org. Set on first signup → HubSpot
  // sync. Used to update the same Contact when trial milestones fire.
  hubspotContactId: text('hubspot_contact_id'),
  hubspotDealId: text('hubspot_deal_id'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    // Partial index for the connected-account lookup (webhook
    // handler resolves event.account → org via this index).
    // Skipped for orgs that haven't started Connect onboarding.
    stripeAccountIdx: index('organizations_stripe_account_id_idx').on(
      t.stripeAccountId
    ),
  })
);

/**
 * A user can be a member of multiple orgs. Each membership has a role.
 * v0.1: most users will be in one org. The schema supports many.
 */
export const members = sqliteTable(
  'members',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    // v2 M2+ H0 (RBAC refactor, 2026-08-15) — 7-role enum. The
    // capability matrix in app/src/lib/permissions.ts maps each
    // role to a set of actions. See RBAC.md §1.3 + §1.4.
    //
    // The role enum is hierarchical via hasRoleAtLeast():
    //   owner (6) > admin (5) > manager (4) > accountant (3)
    //   > member (2) > viewer (1) > crew (separate axis)
    //
    // The crew role is NOT a strict subset of member — it has
    // DIFFERENT capabilities (clock in/out + see assigned jobs,
    // but NOT see customers / bids). It's a separate axis, not
    // a tier below member. The capability matrix reflects this.
    //
    // Locked defaults: 7 roles per the locked Q0.1-Q0.5 in
    // RBAC.md §1.9.
    role: text('role', {
      enum: ['owner', 'admin', 'manager', 'accountant', 'member', 'crew', 'viewer']
    }).notNull().default('member'),
    // M3 (archive/V2-M3-SCHEDULING-TIMEKEEPING.md) — per-membership type.
    // 'office' gets the full /app dashboard (existing v1 behavior).
    // 'crew' gets the new /app/crew surface. Default 'office' so
    // every existing row is preserved. See migration 0020.
    //
    // Per H0 (2026-08-15): the `type` column is now denormalized.
    // The role enum is the source of truth for capabilities; the
    // type column is the source of truth for which surface to
    // render (/app vs /app/crew). Migration 0044 backfills
    // (role='member', type='crew') → role='crew' so the role
    // matches the type. Future v3 PR drops the type column
    // entirely (the rendering checks role instead of type).
    type: text('type', { enum: ['office', 'crew'] }).notNull().default('office'),
    invitedBy: text('invited_by').references(() => user.id, { onDelete: 'set null' }),
    invitedAt: integer('invited_at', { mode: 'timestamp_ms' }),
    acceptedAt: integer('accepted_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    userOrgIdx: index('members_user_org_idx').on(t.userId, t.orgId),
    orgIdx: index('members_org_idx').on(t.orgId),
    orgTypeIdx: index('idx_members_org_type').on(t.orgId, t.type),
    // H0 (2026-08-15) — new index for the role filter. Used by
    // the capability matrix in app/src/lib/permissions.ts and
    // the role chip in the topbar.
    orgRoleIdx: index('idx_members_org_role').on(t.orgId, t.role),
  })
);

/**
 * v2 M2+ H0 (RBAC refactor, 2026-08-15) — custom capability grants
 * that override a user's role default. Per RBAC.md §1.3 + locked
 * Q0.2 (ship the table in H0, defer the UI to v3).
 *
 * Most orgs never need this. The role-based matrix in
 * app/src/lib/permissions.ts covers 99% of use cases. But edge
 * cases exist:
 *   - "This admin shouldn't be able to delete customers"
 *     (compliance requirement)
 *   - "This member needs to manage service providers for one
 *     specific account" (temporary delegation)
 *   - "My intern needs to view bids but not customer data"
 *     (narrow access)
 *
 * The (org_id, user_id, capability) UNIQUE constraint ensures one
 * row per (user, capability) per org. Updates replace.
 *
 * The granted column is a boolean-as-integer (1 = grant, 0 =
 * revoke). Grants can both ADD capabilities the role doesn't
 * grant, and REVOKE capabilities the role would otherwise grant.
 * This is the standard RBAC-with-overrides pattern.
 *
 * The expires_at column is for temporary delegation: "this
 * intern can view bids until August 15." The canWithOverrides()
 * function checks this on every call.
 *
 * The reason column is a free-text audit field. Surfaces in the
 * future v3 grant UI and the H3 activity log.
 */
export const permissionGrants = sqliteTable(
  'permission_grants',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    capability: text('capability').notNull(),
    granted: integer('granted').notNull(),
    grantedByUserId: text('granted_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }),
    reason: text('reason'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgUserIdx: index('permission_grants_org_user_idx').on(t.orgId, t.userId),
    expiresAtIdx: index('permission_grants_expires_at_idx').on(t.expiresAt),
  })
);

/**
 * Pending team invites for an organization.
 *
 * v0.8 (week 10+): owner/admin creates an invite → row inserted here,
 * email sent via Resend with a /invite/:token link. Recipient accepts
 * (or signs up then accepts) → members row created, this row marked
 * accepted. Used-once (acceptedAt set on accept), expires after 14 days.
 *
 * The token is 32 chars of base64url = 256 bits of entropy. Unguessable.
 *
 * Why a separate table from `members`: invites exist BEFORE the user
 * has signed up. We can't put them in `members` (which FKs to user) until
 * the recipient has an account.
 */
export const orgInvites = sqliteTable(
  'org_invites',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: text('role', { enum: ['owner', 'admin', 'manager', 'accountant', 'member', 'crew', 'viewer'] }).notNull().default('member'),
    token: text('token').notNull().unique(),
    invitedBy: text('invited_by').references(() => user.id, { onDelete: 'set null' }),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    acceptedAt: integer('accepted_at', { mode: 'timestamp_ms' }),
    acceptedBy: text('accepted_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgIdx: index('org_invites_org_idx').on(t.orgId),
    emailIdx: index('org_invites_email_idx').on(t.email),
    tokenIdx: index('org_invites_token_idx').on(t.token),
  })
);

// ============================================================================
// §C. Bidding engine
// ============================================================================

/**
 * A price profile is an operator's tuned calculator: their wages, overhead, profit, productivity rates, etc.
 * Each org can have multiple profiles (e.g. "Daytime commercial", "Nightly commercial", "Residential").
 * The what-if comparison feature lets an operator switch profiles mid-bid.
 */
export const priceProfiles = sqliteTable(
  'price_profiles',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
    // Wage in cents per hour.
    wagePerHourCents: integer('wage_per_hour_cents').notNull(),
    // Overhead % (0–100). Applied to total labor cost.
    overheadPct: integer('overhead_pct').notNull(),
    // Profit % (0–100). Applied to (labor + overhead + consumables).
    profitPct: integer('profit_pct').notNull(),
    // JSON: { "office": 2500, "restroom": 800, "lobby": 3000, ... } (sq ft per hour per task type)
    productivity: text('productivity', { mode: 'json' }).$type<Record<string, number>>().notNull(),
    // Cents per square foot for consumables.
    consumablesPerSqftCents: integer('consumables_per_sqft_cents').notNull().default(0),
    // Region (e.g., "US-CA-BayArea"). For future regional adjustments.
    region: text('region'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgIdx: index('price_profiles_org_idx').on(t.orgId),
  })
);

// ============================================================================
// §D. CRM
// ============================================================================

export const customers = sqliteTable(
  'customers',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    address: text('address'),
    // Normalized 5-digit US ZIP extracted from `address` on write. The
    // list view sorts by this column when the user clicks "Address" so
    // rows group by neighborhood instead of by full-address string. See
    // src/lib/zip.ts. Nullable because the address may not include a
    // ZIP (PO boxes, non-US addresses, partial data).
    zipCode: text('zip_code'),
    contactName: text('contact_name'),
    contactEmail: text('contact_email'),
    contactPhone: text('contact_phone'),
    notes: text('notes'),
    // v2 M2+ H7a (2026-08-16) — Customer Portal (Phase 3) auth model.
    // 0 (default) = portal access disabled; the customer exists in
    // the org's CRM but cannot sign in to /portal/*. 1 = portal
    // access enabled; the customer can sign in via magic link (H7b)
    // and access /portal/dashboard. The org-admin "enable portal
    // access" action (H7b) is the tier gate — setting this to 1 on
    // a customer in a non-Corporate org returns 402. The
    // requireCustomer middleware checks ONLY this flag (no tier
    // coupling in the middleware). See DB-HARDEN.md §7 + RBAC.md
    // §6 + TIER-AUDIT.md §1.5 + migration 0049.
    portalAccessEnabled: integer('portal_access_enabled', { mode: 'boolean' }).notNull().default(false),
    // v2 M2+ H7d.10 polish (2026-08-17) — per-customer tax
    // exemption. true = bid create flow stamps tax_rate_bps=0
    // on the bid (regardless of the org's default tax rate).
    // The bid is the source of truth from then on; flipping
    // this flag after a bid is created has no effect on the
    // bid. Operator can still override per-bid via Quick Edit.
    // The natural use case: a nonprofit customer who is
    // tax-exempt; an operator with a mix of taxable + exempt
    // customers sets the org's default to the tax rate, then
    // marks each exempt customer here. Migration 0056.
    taxExempt: integer('tax_exempt', { mode: 'boolean' }).notNull().default(false),
    // v2 M5 Stripe Connect MVP (2026-08-25) — the Stripe Customer
    // (cus_xxx) on the SMB's CONNECTED account (not the platform).
    // Created lazily on the first invoice payment for this customer
    // (the MVP doesn't pre-create). Used by the connected-account
    // Checkout flow to bind the PaymentIntent's customer field. See
    // docs/M5-STRIPE-CONNECT.md §3.2.
    stripeCustomerId: text('stripe_customer_id'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgIdx: index('customers_org_idx').on(t.orgId),
    zipIdx: index('customers_zip_idx').on(t.orgId, t.zipCode),
    // Partial index for the connected-account lookup (webhook handler
    // resolves metadata.tidyCustomerId → stripeCustomerId). Skipped for
    // customers that haven't been pushed to Stripe yet.
    stripeCustomerIdx: index('customers_stripe_customer_id_idx').on(t.stripeCustomerId),
  })
);

export const prospects = sqliteTable(
  'prospects',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    source: text('source', { enum: ['web_form', 'referral', 'manual', 'import'] }).notNull().default('manual'),
    name: text('name').notNull(),
    contactName: text('contact_name'),
    contactEmail: text('contact_email'),
    contactPhone: text('contact_phone'),
    status: text('status', { enum: ['new', 'contacted', 'quoted', 'won', 'lost'] })
      .notNull()
      .default('new'),
    notes: text('notes'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgIdx: index('prospects_org_idx').on(t.orgId),
    statusIdx: index('prospects_status_idx').on(t.orgId, t.status),
  })
);

// ============================================================================
// §E. Buildings / Areas
// ============================================================================

export const buildings = sqliteTable(
  'buildings',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    customerId: text('customer_id').references(() => customers.id, { onDelete: 'cascade' }),
    prospectId: text('prospect_id').references(() => prospects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    address: text('address'),
    // Normalized 5-digit US ZIP — see customers.zipCode. Populated on
    // write via extractZip(src/lib/zip.ts). The list view's address
    // sort uses this column for geographic clustering.
    zipCode: text('zip_code'),
    sqft: integer('sqft'),
    numRooms: integer('num_rooms'),
    // Segment discriminator — 'commercial' or 'residential'.
    // Drives which task taxonomy the bid builder uses.
    segment: text('segment', { enum: ['commercial', 'residential'] })
      .notNull()
      .default('commercial'),
    // Building-layout template (Level 2 / LLM-SHIFT-PLAN.md §Level 2).
    // The segment name (e.g. 'office', 'medical') — the application
    // layer looks up the matching template via
    // GET /api/building-templates/:segment (which returns the per-org
    // customization if one exists, otherwise the global).
    //
    // v0.7.7: this column is intentionally NOT a SQL FK to
    // building_templates.segment any more. The 0035 migration
    // dropped the FK because (a) `segment` is no longer UNIQUE
    // (two rows with the same segment can coexist: one global,
    // one per-org), and (b) SQLite requires FK target columns to
    // be UNIQUE or PRIMARY KEY, so the old FK is invalid. The app
    // layer (POST /api/buildings + PATCH /api/buildings/:id) now
    // validates the segment against the active org's available
    // templates before accepting the write.
    templateSegment: text('template_segment'),
    // M3 (archive/V2-M3-SCHEDULING-TIMEKEEPING.md) — per-building geofence
    // radius in meters. Default 200m. Office overrides per-building
    // in /app/buildings/:id. Range enforced at the app layer
    // (50m–1000m; 0 = disabled). See migration 0021.
    geofenceRadiusM: integer('geofence_radius_m').notNull().default(200),
    // M3 (archive/V2-M3-SCHEDULING-TIMEKEEPING.md) — building GPS center.
    // Both nullable; the geofence check is skipped when either is
    // null. Office sets via /app/buildings/:id. App-layer validation
    // (lat ∈ [-90, 90], lng ∈ [-180, 180]). See migration 0024.
    lat: real('lat'),
    lng: real('lng'),
    // M3.5 (M3.5-FIELD-OPS.md §3.3) — last geocode attempt timestamp
    // (unix epoch ms). NULL = "never attempted." The geocode backfill
    // cron (nightly 02:00 UTC per M3.5 §6 Task #2 / shipped
    // 2026-08-20 as v0.10.11) re-tries rows where lat IS NULL OR
    // geocoded_at < now() - 30 days, rate-limited at 1 req/sec for
    // Nominatim's free-tier policy. See migration 0071.
    geocodedAt: integer('geocoded_at'),
    // M3.5 (M3.5-FIELD-OPS.md §3.3 / §6 Task #2) — backoff metadata
    // for the geocode cron. JSON shape:
    //   { count: number, lastAttemptAt: number, nextRetryAt: number|null,
    //     provider: 'mapbox'|'nominatim'|null, lastError?: string }
    // The cadence doubles from a 30-day starting point (attempt 1 = 30d,
    // 2 = 60d, 3 = 120d, 4 = 240d, 5 = 365d) then stops. If the
    // operator edits the building (buildings.updatedAt advances
    // past attempts.lastAttemptAt), the count resets to 0 (a fresh
    // address usually fixes the failure). See migration 0076.
    geocodeAttempts: text('geocode_attempts'),
    notes: text('notes'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgIdx: index('buildings_org_idx').on(t.orgId),
    customerIdx: index('buildings_customer_idx').on(t.customerId),
    prospectIdx: index('buildings_prospect_idx').on(t.prospectId),
    zipIdx: index('buildings_zip_idx').on(t.orgId, t.zipCode),
    // M3.5 geocode-backfill cron: scan by org + geocoded_at to
    // find rows that need retrying (lat NULL OR geocoded_at stale).
    // See migration 0071.
    orgGeocodedAtIdx: index('idx_buildings_org_geocoded_at').on(t.orgId, t.geocodedAt),
    // M3.5 geocode-backfill cron (2026-08-20): partial-scan index
    // for the backoff-metadata JSON column. The cron queries
    //   WHERE json_extract(geocode_attempts, '$.nextRetryAt') <= ?
    // to find rows whose retry window has opened. The composite
    // (org_id, geocode_attempts) matches the cron's per-org scoping
    // without scanning the whole table. See migration 0076.
    orgGeocodeAttemptsIdx: index('idx_buildings_org_geocode_attempts').on(t.orgId, t.geocodeAttempts),
  })
);

/**
 * v2 M4 iOS Scanner Session 1 (2026-08-23) — building_measurements.
 *
 * Per M4-IOS-AR-MOBILE.md §2.1: the AR room scanner captures a
 * building's geometry (total sqft + per-surface breakdown + the
 * .usdz file) and posts it to /api/buildings/:id/measurements.
 * This table stores the measurement rows. The .usdz file lives
 * in R2 (tidy-scans bucket) and r2_usdz_key references it.
 *
 * The crew scans a building they're working at (the common case
 * is "I'm on this job site, I'm scanning this building") and the
 * measurement + photos attach. The office sees the scan in the
 * building detail page within 2 seconds (realtime). For Session 2
 * the iOS app wires the Scanner tab to POST here; for Session 3
 * the office-side flow (scans attached to bid drafts) extends this.
 *
 * Surfaces and rooms are stored as TEXT (JSON-encoded) because D1
 * SQLite has no native JSON type. The app layer parses them on
 * read (lib/safe-json.ts).
 *
 * `source` is the scanner origin. v1 = 'mobile_scanner' (the
 * crew iOS app). Future values:
 *   - 'office_scanner' (estimator on-site with iPhone Pro, Session 3)
 *   - 'manual' (operator entered sqft by hand, polish)
 *
 * FK semantics:
 *   - building_id ON DELETE CASCADE: deleting a building deletes
 *     its scans (they're building-scoped history)
 *   - captured_by_user_id ON DELETE RESTRICT: deleting a user
 *     shouldn't delete their scans (audit trail — same pattern
 *     as job_photos' captured_by_user_id = SET NULL but stricter
 *     here because scans are operator/crew evidence)
 */
export const buildingMeasurements = sqliteTable(
  'building_measurements',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    buildingId: text('building_id')
      .notNull()
      .references(() => buildings.id, { onDelete: 'cascade' }),
    // Computed from room.floors (width × length, m² → sqft via ×
    // 10.7639). NOT NULL — a scan with no sqft isn't a scan.
    totalSqft: real('total_sqft').notNull(),
    // JSON: [{ category: 'carpet'|'hardwood'|'tile'|'floor'|'other', sqft: number }].
    // Empty array is fine (the scanner couldn't classify surfaces).
    // Stored as TEXT per the D1 SQLite constraint.
    surfaces: text('surfaces').notNull().default('[]'),
    // JSON: [{ label: string, lengthM: number, widthM: number,
    //          heightM: number, sqft: number }]. Default '[]' — v1
    // of the iOS app only computes totalSqft + surfaces; per-room
    // breakdown ships in v1.1 when RoomPlan's per-section detection
    // is wired into the W4 processor.
    rooms: text('rooms').notNull().default('[]'),
    // Device clock when the scan completed (unix-ms). The server
    // uses this, NOT createdAt, because the device clock is what
    // the user saw during the scan (the iOS app's scan result
    // carries its own capturedAt).
    capturedAt: integer('captured_at', { mode: 'timestamp_ms' }).notNull(),
    capturedByUserId: text('captured_by_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    // Scanner origin. v1 = 'mobile_scanner'. Future: 'office_scanner',
    // 'manual'. CHECK constraint enforces the union at the DB layer.
    source: text('source', { enum: ['mobile_scanner', 'office_scanner', 'manual'] })
      .notNull()
      .default('mobile_scanner'),
    // The .usdz RoomPlan file in the tidy-scans R2 bucket. NULL
    // until Session 2 wires the upload. Path-style:
    //   {orgId}/{buildingId}/{measurementId}.usdz
    r2UsdzKey: text('r2_usdz_key'),
    // Free text the crew can add at submit time
    // ("loading dock 2, ask for Maria").
    notes: text('notes'),
    // Server-side insert timestamp (unix-ms).
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),

    // =================================================================
    // v2 M4 iOS M5.1a (2026-09-03) — "Capture everything" AR scanner
    // (https://docs/M4-IOS-M5-CAPTURE-EVERYTHING.md §3)
    // =================================================================
    // 4 new JSON columns + 3 scalar columns. Captures the per-object
    // + per-section data that RoomPlan provides in iOS 17+ but we
    // weren't reading before. The wedge — "we measure more than the
    // competition."
    //
    // captured_objects: array of CapturedObject — one per furniture /
    // fixture RoomPlan detected (chair, table, sink, toilet, etc.,
    // 16 categories). Each carries its category + confidence +
    // dimensions + transform + attributes (sub-types) + story +
    // parentIdentifier. Default '[]' for backward compat.
    capturedObjects: text('captured_objects').notNull().default('[]'),
    // sections: array of CapturedSectionInfo — one per semantic region
    // RoomPlan detected (kitchen, bedroom, etc., 6 labels). Each
    // carries its label + center + story. Default '[]'.
    sections: text('sections').notNull().default('[]'),
    // room_identifier: the top-level CapturedRoom.identifier UUID.
    // Cross-reference key for the M5.4 building cache ("the last
    // measurement for this building was identifier X — match on the
    // next scan"). Nullable.
    roomIdentifier: text('room_identifier'),
    // story: the CapturedRoom.story int (iOS 17+). Multi-floor
    // support. Most cleaning is single story so this is usually 0.
    story: integer('story'),
    // schema_version: the CapturedRoom.version int (iOS 17+). Forward
    // compat — if Apple bumps the RoomPlan schema version, we can
    // detect old data and migrate.
    schemaVersion: integer('schema_version'),
    // measurement_payload: sidecar JSON for future fields that don't
    // justify a dedicated column. Currently holds:
    //   - surfaceConfidence: per-surface high/medium/low counts
    //     (drives the M5.2 review UI's confidence warnings)
    //   - doorIsOpenCount: number of doors currently open
    //     (cleaning context — was the door left open?)
    // Default '{}'.
    measurementPayload: text('measurement_payload').notNull().default('{}'),

    // =================================================================
    // v2 M4 iOS M5.1b (2026-09-04) — per-surface metadata.
    // (https://docs/M4-IOS-M5-CAPTURE-EVERYTHING.md §3)
    // =================================================================
    // 2 new JSON columns + 1 scalar column. Captures per-surface
    // data (polygon corners, curves, confidence, parent groups)
    // + per-door isOpen state + the polygon-accurate sqft scalar
    // (the bid form's banner shows this when it differs from the
    // bounding-box totalSqft).
    //
    // captured_surfaces: array of CapturedSurface — one per wall /
    // door / window / opening / floor RoomPlan detected. Default
    // '[]' for backward compat. Each carries the full surface
    // state (category + confidence + dimensions + transform +
    // polygonCorners + curve + completedEdges + story +
    // parentIdentifier). The category string includes
    // "door_open" / "door_closed" for the door isOpen state.
    capturedSurfaces: text('captured_surfaces').notNull().default('[]'),
    // door_states: array of {id, isOpen} — per-door isOpen
    // breakdown (the M5.1a `doorIsOpenCount` is the rollup; this
    // is the per-door data). Default '[]'.
    doorStates: text('door_states').notNull().default('[]'),
    // polygon_accurate_sqft: scalar — the sum of polygon-accurate
    // areas across all floor surfaces that have polygon corners.
    // Falls back to total_sqft when no polygon corners are
    // present. Nullable.
    polygonAccurateSqft: real('polygon_accurate_sqft'),
  },
  (t) => ({
    // The "show me all scans for this building" query (web app
    // building detail page + iOS recent-scans list).
    orgBuildingIdx: index('idx_building_measurements_org_building').on(t.orgId, t.buildingId),
    // The recent-scans list per org (iOS Scanner tab "Recent"
    // section, Session 2). Composite matches the orderBy.
    orgCapturedAtIdx: index('idx_building_measurements_org_captured_at').on(t.orgId, t.capturedAt),
    // The M5.4 building cache lookup — "this building's last
    // measurement had identifier X — match on the next scan".
    roomIdentifierIdx: index('idx_building_measurements_room_identifier').on(t.roomIdentifier),
  })
);

/**
 * v2 M4 iOS Scanner Session 1 (2026-08-23) — scan_photos.
 *
 * Per M4-IOS-AR-MOBILE.md §2.1: the crew snaps reference photos
 * during an AR scan (damage, stains, special instructions).
 * These attach to the building_measurement (not the schedule_entry)
 * because the scan is the unit of work, not the schedule entry.
 *
 * Shape mirrors job_photos (the M3.5 §1.4 pattern) but with:
 *   - measurement_id FK instead of schedule_entry_id FK
 *   - photo kinds are scan-specific: 'before_scan' (the room
 *     before any work), 'during_scan' (mid-scan reference like
 *     "this stain needs special attention"), 'after_scan' (the
 *     room after the scan finished), 'detail' (closeup of a
 *     specific issue — damage, material type, etc.)
 *
 * The 'detail' kind doesn't fit a before/after timeline — it's
 * a snapshot of context the office needs to see (e.g. "the
 * floor has a crack at this corner"). The web app's building
 * detail page renders all kinds in chronological order with
 * the kind as the section header.
 *
 * Status flow mirrors job_photos: 'pending' (initiate only)
 * → 'uploaded' (bytes uploaded + status commit) → can be
 * 'failed' if the client wants to flag a broken upload.
 */
export const scanPhotos = sqliteTable(
  'scan_photos',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    measurementId: text('measurement_id')
      .notNull()
      .references(() => buildingMeasurements.id, { onDelete: 'cascade' }),
    kind: text('kind', {
      enum: ['before_scan', 'during_scan', 'after_scan', 'detail'],
    })
      .notNull()
      .default('detail'),
    r2Key: text('r2_key').notNull(),
    lat: real('lat'),
    lng: real('lng'),
    capturedAt: integer('captured_at', { mode: 'timestamp_ms' }).notNull(),
    capturedByUserId: text('captured_by_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    status: text('status', { enum: ['pending', 'uploaded', 'failed'] })
      .notNull()
      .default('pending'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    // "Show me all photos for this measurement" — the building
    // detail page's measurements section + the iOS app's
    // scan-result popover.
    orgMeasurementIdx: index('idx_scan_photos_org_measurement').on(t.orgId, t.measurementId),
    // The retention cron (future polish) + the recent-scans list.
    orgCapturedAtIdx: index('idx_scan_photos_org_captured_at').on(t.orgId, t.capturedAt),
  })
);

/**
 * Building-layout templates (Level 2 / LLM-SHIFT-PLAN.md §Level 2).
 * One row per (org_id, segment) pair — globals have org_id NULL, per-org
 * customizations have org_id set.
 *
 * The bid builder uses this table when an operator picks a building
 * with no areas — it offers to pre-populate from `area_defaults` so
 * the operator can produce a first bid in <60s with no prior data.
 *
 * The `applies_to` field ties a template to the 2-value building
 * segment ('commercial' / 'residential') that already exists on the
 * `buildings` table. This keeps the existing 2-value enum intact
 * (v1's bid-taxonomy discriminator) while adding a more granular
 * layout descriptor at the template level.
 *
 * `area_defaults` is a JSON array of:
 *   { name: string, pct: number, task: string, sort_order: number }
 * where `pct` is the percent of the building's total sqft this area
 * should default to. The operator can override per-area on the form.
 *
 * Persisted as a TEXT column (JSON-encoded) because D1 SQLite has no
 * native JSON type. The app layer parses it on read.
 *
 * === Per-org templates (v0.7.7, migration 0035) ===
 *
 * Before 0035, the table was PRIMARY KEY (segment) and rows were
 * always global (org_id was implicit). After 0035, the PK is a
 * synthetic `id` (32-char hex, generated by app/lib/id.ts), and
 * `org_id` is a nullable FK to organizations. Two rows with the
 * same `segment` can coexist if one is a global seed (org_id NULL)
 * and one is an org customization (org_id set). Uniqueness is
 * enforced by two partial unique indexes:
 *   - `building_templates_global_segment_uq`
 *     UNIQUE (segment) WHERE org_id IS NULL
 *   - `building_templates_org_segment_uq`
 *     UNIQUE (segment, org_id) WHERE org_id IS NOT NULL
 *
 * The buildings.template_segment FK references `segment` (not id).
 * SQLite's FK semantics are "any matching row is fine" — the FK is
 * satisfied as long as SOME row has segment=X. The app layer picks
 * per-org first, then global. See app/src/routes/building-templates.ts.
 */
export const buildingTemplates = sqliteTable(
  'building_templates',
  {
    // Synthetic PK (32-char hex, same shape as generateId() in
    // lib/id.ts but without the version nibble). Generated by the
    // app layer on insert; deterministic for globals only at
    // migration time (randomblob in 0035).
    id: text('id').primaryKey(),
    // 'office', 'medical', 'school', 'restaurant', 'gym', ... —
    // not unique by itself; uniqueness is per the partial indexes
    // above (global-segment or per-org-segment).
    segment: text('segment').notNull(),
    label: text('label').notNull(),         // 'Office', 'Medical-grade', 'School', ...
    description: text('description'),
    // 'commercial' / 'residential' / 'both' — which value of
    // buildings.segment this template is valid for. Filters the
    // dropdown in the building form.
    appliesTo: text('applies_to', { enum: ['commercial', 'residential', 'both'] })
      .notNull()
      .default('commercial'),
    // JSON: [{ name, pct, task, sort_order }, ...]
    areaDefaults: text('area_defaults').notNull(),
    // Hint shown on the "Use template" card in the bid form.
    hint: text('hint'),
    // NULL = global seed template (every org sees it). Set = per-org
    // customization (only that org sees it). The GET endpoint
    // filters by `org_id IS NULL OR org_id = :currentOrg`.
    orgId: text('org_id').references(() => organizations.id, { onDelete: 'cascade' }),
    // Audit.
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    // The two partial unique indexes (migration 0035) — declared
    // here so drizzle-kit picks them up if we ever run
    // `pnpm db:generate` (the migration is hand-written, but the
    // schema is the source of truth for future regenerations).
    globalSegmentUq: uniqueIndex('building_templates_global_segment_uq')
      .on(t.segment)
      .where(sql`${t.orgId} IS NULL`),
    orgSegmentUq: uniqueIndex('building_templates_org_segment_uq')
      .on(t.segment, t.orgId)
      .where(sql`${t.orgId} IS NOT NULL`),
    orgIdIdx: index('building_templates_org_id_idx').on(t.orgId),
  }),
);

export const areas = sqliteTable(
  'areas',
  {
    id: text('id').primaryKey(),
    buildingId: text('building_id')
      .notNull()
      .references(() => buildings.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    sqft: integer('sqft'),
    surface: text('surface'),
    // Task to perform (e.g. "vacuum", "mop", "sanitize", "dust").
    // v1 task catalog is hardcoded; v2 lets operators define their own.
    task: text('task'),
    notes: text('notes'),
  },
  (t) => ({
    buildingIdx: index('areas_building_idx').on(t.buildingId),
  })
);

// ============================================================================
// §F. Bids
// ============================================================================

export const bids = sqliteTable(
  'bids',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    customerId: text('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    prospectId: text('prospect_id').references(() => prospects.id, { onDelete: 'set null' }),
    buildingId: text('building_id').references(() => buildings.id, { onDelete: 'set null' }),
    priceProfileId: text('price_profile_id').references(() => priceProfiles.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    status: text('status', { enum: ['draft', 'sent', 'viewed', 'won', 'lost'] })
      .notNull()
      .default('draft'),
    totalCents: integer('total_cents').notNull().default(0),
    /**
     * v2 M2+ H7d.10 (2026-08-16) — proposal-level tax breakdown
     * for BidGuru/ZenMaid parity. Sum of line-item totals, before
     * tax. Stamped at create time from line items; recomputed on
     * line-item edit. Mirror of `invoices.subtotal_cents`.
     * Migration 0055.
     */
    subtotalCents: integer('subtotal_cents').notNull().default(0),
    /**
     * v2 M2+ H7d.10 (2026-08-16) — tax amount in cents. Computed
     * as `round(subtotal_cents * tax_rate_bps / 10000)`. Stored on
     * the bid so the proposal PDF + customer portal bid detail
     * page can show the breakdown without re-deriving. Migration 0055.
     */
    taxCents: integer('tax_cents').notNull().default(0),
    /**
     * v2 M2+ H7d.10 (2026-08-16) — tax rate in basis points
     * (e.g. 825 = 8.25%). Copied from `organizations.default_tax_rate_bps`
     * at create time. The bid is self-contained from then on; the
     * per-bid override lets the operator charge different rates
     * (e.g. 0% for tax-exempt customers). Migration 0055.
     */
    taxRateBps: integer('tax_rate_bps').notNull().default(0),
    /**
     * Visits per month (1 = one-time, 22 = nightly M–F, etc.).
     * Stored on the bid so the PDF's "monthly total" matches what the operator
     * saved. Defaults to 1 (one-time deep clean, etc.).
     */
    visitsPerMonth: integer('visits_per_month').notNull().default(1),
    /**
     * Optional subtitle rendered on the PDF cover page (e.g. "Q3 2026
     * refresh" or "Punch-list after May 12 walk-through"). Max 200 chars.
     * Persisted on the bid so the operator doesn't have to re-enter it
     * every time they regenerate the PDF.
     */
    coverSubtitle: text('cover_subtitle'),
    /**
     * Internal notes (separate from the customer-facing
     * `coverSubtitle`). Captured by the chat's "Anything else?"
     * question; pre-fills the workspace's "Notes (internal)"
     * textarea when the chat redirects to the workspace with
     * ?from=<bid_id>. Migration 0031 (2026-08-13).
     */
    notes: text('notes'),
    /**
     * Number of rooms in the building this bid is for. Captured
     * by the chat's "How many rooms?" question (step 5). Defaults
     * to null on existing rows. Migration 0032 (2026-08-13).
     */
    numRooms: integer('num_rooms'),
    /**
     * Cleaning segment: 'commercial' or 'residential'. Captured by
     * the chat's "What kind of cleaning?" question (step 6). Set
     * as a text column with an enum constraint at the application
     * layer. Migration 0032 (2026-08-13).
     */
    segment: text('segment', { enum: ['commercial', 'residential'] }),
    /**
     * v2 M1 PR2 (2026-08-14) — reason the bid was marked lost, per
     * V2-M1.md §10.0 Q3.2. NULL = either the bid isn't lost, or
     * the user picked "Skip" on the "Mark as lost" popup. The
     * 6-option radio group (Price / Scope / Timing / Lost to
     * competitor / Project cancelled / Other) is the source of
     * truth for non-NULL values; the "Other" reason is stored as
     * the same enum value 'other' and the operator's free-text
     * input is stored in the existing `notes` field (prefixed with
     * "[Lost reason] " for downstream filtering). See migration
     * 0037_bids_lost_reason.sql.
     */
    lostReason: text('lost_reason', {
      enum: ['price', 'scope', 'timing', 'competitor', 'cancelled', 'other'],
    }),
    /**
     * v3 (2026-08-11): per-bid toggle for which sub-categories render
     * in the proposal PDF line-item sub-line. JSON array of
     * 'count' | 'sqft' | 'hours' | 'rate'. NULL = all four (default).
     * Stored as TEXT (JSON-encoded) since SQLite has no array type.
     */
    showSubCategories: text('show_sub_categories'),
    // Tracking
    sentAt: integer('sent_at', { mode: 'timestamp_ms' }),
    viewedAt: integer('viewed_at', { mode: 'timestamp_ms' }),
    decidedAt: integer('decided_at', { mode: 'timestamp_ms' }),
    followUpCount: integer('follow_up_count').notNull().default(0),
    // PDF
    pdfR2Key: text('pdf_r2_key'),
    /**
     * v2 M1 PR4 (2026-08-15) — bids.source_contract_id (per
     * V2-M1.md §5.3 Q5.5). Set when this bid is a RENEWAL of an
     * existing contract (created via the "Generate renewal
     * proposal" action). Nullable + FK to contracts(id) ON
     * DELETE SET NULL. Drives the "Renewal of: [Contract name]"
     * eyebrow on the bid detail popup. The bid still has its
     * normal customer_id + source_bid_id lineage too — this is
     * the renewal-specific pointer. Migration 0042.
     */
    sourceContractId: text('source_contract_id').references(
      (): AnySQLiteColumn => contracts.id,
      { onDelete: 'set null' }
    ),
    /**
     * v2 M4 iOS M5.2c (2026-09-05) — the operator's scan review
     * decisions, JSON-encoded `ScanReviewSidecar` (the iOS
     * type defined in `ios/TidyGo/Sources/Modules/Scanner/
     * ScanReviewState.swift`). Stores the full scan + the
     * include/exclude sets + the operator's edited dimensions
     * + the low-confidence count. Nullable: bids without a
     * scan (manual entry, web-only) leave it null. M5.3 reads
     * this for per-attribute pricing + the "you excluded 4
     * chairs worth $X" audit prompt. Migration 0087.
     */
    scanReviewSidecar: text('scan_review_sidecar'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgStatusIdx: index('bids_org_status_idx').on(t.orgId, t.status),
    orgCreatedIdx: index('bids_org_created_idx').on(t.orgId, t.createdAt),
    // v2 M1 PR4 (2026-08-15): source_contract_id index (migration
    // 0042). Covers the "renewals of this contract" query (the
    // contract detail popup's renewal-history section).
    sourceContractIdx: index('idx_bids_source_contract').on(t.sourceContractId),
  })
);

export const bidLineItems = sqliteTable(
  'bid_line_items',
  {
    id: text('id').primaryKey(),
    bidId: text('bid_id')
      .notNull()
      .references(() => bids.id, { onDelete: 'cascade' }),
    areaId: text('area_id').references(() => areas.id, { onDelete: 'set null' }),
    description: text('description').notNull(),
    task: text('task'),
    // Denormalized snapshot fields (cached so a price-profile change doesn't rewrite history).
    // hours stored as int * 100 to avoid floats (e.g. 2.4 hours = 240).
    sqft: integer('sqft').notNull().default(0),
    hoursX100: integer('hours_x100').notNull().default(0),
    rateCentsPerHour: integer('rate_cents_per_hour').notNull().default(0),
    totalCents: integer('total_cents').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    // v3 proposal redesign (2026-08-11): count = number of physical
    // instances of this area (e.g. 2 restrooms); shown as "x2" in the
    // sub-line. freq = cadence label shown next to the price
    // ("monthly" / "weekly" / "per visit"). Both default to safe
    // values so existing rows continue to render.
    count: integer('count').notNull().default(1),
    freq: text('freq').notNull().default('monthly'),
  },
  (t) => ({
    bidIdx: index('bid_line_items_bid_idx').on(t.bidId),
  })
);


/**
 * v2 M1 PR4 (2026-08-15) — Contracts (per V2-M1.md §5.3).
 * A contract is the work agreement that follows a won bid. The
 * contract carries start/end dates, renewal flag, and a JSON
 * snapshot of the source bid's line items at the moment of
 * creation (subsequent bid edits do NOT change the contract's
 * snapshot).
 *
 * Status is one of:
 *   - 'active'    — the contract is in force (default)
 *   - 'expiring'  — COMPUTED on read (end_date < now+30d AND
 *                   status='active'). Not stored as a DB value;
 *                   the page queries the "Expiring in 30d"
 *                   group as a filtered view of 'active'.
 *   - 'expired'   — past end_date
 *   - 'renewed'   — replaced by a renewal contract
 *   - 'cancelled' — operator cancelled
 *
 * The renewal lineage is tracked two ways:
 *   - source_bid_id: the bid that won and birthed this contract
 *     (nullable for manually-created contracts)
 *   - source_contract_id: when this contract is a renewal of
 *     an earlier contract, this points at the earlier one
 *     (the "old contract → new contract" chain). For the
 *     "renewal bid → new contract" chain, the renewal bid
 *     carries bids.source_contract_id.
 *
 * Migration 0040. The contracts table is empty on a fresh PR4
 * deploy — contracts are created either by
 * createContractFromWonBid() in prospect-conversion.ts (PR4.4)
 * or manually via the Contracts page UI (PR4.2).
 */
export const contracts = sqliteTable(
  'contracts',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    // The bid that won and birthed this contract. NULL allowed
    // for manually-created contracts (no source bid).
    sourceBidId: text('source_bid_id').references(() => bids.id, { onDelete: 'set null' }),
    // For renewals, points at the OLD contract. The chain is
    // old contract → renewal bid → new contract. NULL for
    // original (non-renewal) contracts.
    sourceContractId: text('source_contract_id'),
    name: text('name').notNull(),
    // Timestamp ms (Q5.1: defaults to now() at creation; user
    // can edit in the contract detail popup).
    startDate: integer('start_date', { mode: 'timestamp_ms' }),
    // Timestamp ms. NULL = open-ended (Q5.2). When set, drives
    // the "Expiring in 30d" stat.
    endDate: integer('end_date', { mode: 'timestamp_ms' }),
    renewalFlag: integer('renewal_flag').notNull().default(0),
    autoRenew: integer('auto_renew').notNull().default(0),
    status: text('status', {
      enum: ['active', 'expiring', 'expired', 'renewed', 'cancelled'],
    })
      .notNull()
      .default('active'),
    // JSON snapshot of the source bid's line items at the
    // moment of creation. NOT a reference. Uses the same row
    // format as bid_line_items. If the bid line items format
    // changes post-PR, the snapshot stays valid (it's a
    // frozen copy).
    lineItems: text('line_items'),
    notes: text('notes'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgStatusIdx: index('idx_contracts_org_status').on(t.orgId, t.status),
    customerIdx: index('idx_contracts_customer').on(t.customerId),
    endDateIdx: index('idx_contracts_end_date').on(t.orgId, t.endDate),
    sourceContractIdx: index('idx_contracts_source_contract').on(t.sourceContractId),
  })
);

export const bidAttachments = sqliteTable(
  'bid_attachments',
  {
    id: text('id').primaryKey(),
    bidId: text('bid_id')
      .notNull()
      .references(() => bids.id, { onDelete: 'cascade' }),
    r2Key: text('r2_key').notNull(),
    filename: text('filename').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    bidIdx: index('bid_attachments_bid_idx').on(t.bidId),
  })
);

export const bidTemplates = sqliteTable(
  'bid_templates',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    // JSON: array of { description, task, hoursX100, rateCentsPerHour, totalCents }
    lineItems: text('line_items', { mode: 'json' })
      .$type<Array<Record<string, unknown>>>()
      .notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgIdx: index('bid_templates_org_idx').on(t.orgId),
  })
);

// ============================================================================
// §G. Invoicing
// ============================================================================

export const invoices = sqliteTable(
  'invoices',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'restrict' }),
    bidId: text('bid_id').references(() => bids.id, { onDelete: 'set null' }),
    invoiceNumber: text('invoice_number').notNull(),
    status: text('status', { enum: ['draft', 'sent', 'paid', 'overdue', 'void'] })
      .notNull()
      .default('draft'),
    subtotalCents: integer('subtotal_cents').notNull(),
    taxCents: integer('tax_cents').notNull().default(0),
    totalCents: integer('total_cents').notNull(),
    dueDate: integer('due_date', { mode: 'timestamp_ms' }),
    paidAt: integer('paid_at', { mode: 'timestamp_ms' }),
    /**
     * Free-form note shown on the PDF ("Net 30", "Thanks for the Q3 work",
     * etc.). Capped at 2000 chars in the API. v0.8 (week 9).
     */
    notes: text('notes'),
    /**
     * Pointer to the generated PDF in R2. Set by POST /api/invoices/:id/pdf
     * (or the GET endpoint, which re-generates on demand). Same pattern
     * as `bids.pdf_r2_key`. v0.8 (week 9).
     */
    pdfR2Key: text('pdf_r2_key'),
    // v2 M5 Stripe Connect MVP (2026-08-25) — the PaymentIntent
    // (pi_xxx) on the SMB's connected account. Set when the
    // customer opens the Checkout Session (POST
    // /api/billing/invoices/:id/checkout); resolved back to the
    // invoice via metadata.invoiceId in the webhook. See
    // docs/M5-STRIPE-CONNECT.md §3.3.
    stripePaymentIntentId: text('stripe_payment_intent_id'),
    // The Charge (ch_xxx) on the connected account. Set by the
    // payment_intent.succeeded webhook (the charge is created when
    // the PaymentIntent completes). The unique partial index on
    // stripe_charge_id in the payments table is the canonical
    // dedup key for connected-account webhook retries.
    stripeChargeId: text('stripe_charge_id'),
    // Local mirror of the Stripe state. The MVP uses 4 values
    // (unpaid → processing → paid/failed). 'refunded' is in the
    // enum for v1.1 (when the refund flow ships). The
    // /pay/:invoiceId page reads this column to render the
    // "Thanks, paid!" banner; the route layer flips it from
    // 'unpaid' to 'processing' when the Checkout Session is
    // created and to 'paid' on the webhook.
    stripePaymentStatus: text('stripe_payment_status', {
      enum: ['unpaid', 'processing', 'paid', 'failed', 'refunded'],
    })
      .notNull()
      .default('unpaid'),
    // Unix-ms timestamp from the payment_intent.succeeded webhook.
    // Distinct from the existing `paidAt` column (which the
    // platform-account flow sets) so the MVP can run both flows
    // side-by-side during the deprecation window without
    // overwriting each other. The /pay/:invoiceId banner reads
    // either one.
    stripePaidAt: integer('stripe_paid_at', { mode: 'timestamp_ms' }),
    // The Stripe processing fee in cents. Set by the
    // payment_intent.succeeded webhook from
    // charge.application_fee_amount + charge.balance_transaction.fee
    // (the breakdown differs for connected vs direct charges). The
    // invoice detail page shows "Gross: $X / Fee: $Y / Net: $Z" so
    // the SMB understands the take-home.
    stripeFeeCents: integer('stripe_fee_cents').notNull().default(0),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgStatusIdx: index('invoices_org_status_idx').on(t.orgId, t.status),
    orgDueIdx: index('invoices_org_due_idx').on(t.orgId, t.dueDate),
    numberIdx: uniqueIndex('invoices_number_idx').on(t.orgId, t.invoiceNumber),
    // Partial index for the connected-account PaymentIntent lookup
    // (webhook handler resolves metadata.invoiceId → invoice via
    // this index). Skipped for invoices paid via the platform
    // account (no PaymentIntent is stored on those rows).
    stripePaymentIntentIdx: index('invoices_stripe_payment_intent_id_idx').on(
      t.stripePaymentIntentId
    ),
  })
);

export const invoiceLineItems = sqliteTable(
  'invoice_line_items',
  {
    id: text('id').primaryKey(),
    invoiceId: text('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    description: text('description').notNull(),
    qtyX100: integer('qty_x100').notNull(),
    rateCents: integer('rate_cents').notNull(),
    totalCents: integer('total_cents').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => ({
    invoiceIdx: index('invoice_line_items_invoice_idx').on(t.invoiceId),
  })
);

export const payments = sqliteTable(
  'payments',
  {
    id: text('id').primaryKey(),
    invoiceId: text('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    stripePaymentId: text('stripe_payment_id'),
    amountCents: integer('amount_cents').notNull(),
    status: text('status', { enum: ['pending', 'succeeded', 'failed', 'refunded'] })
      .notNull()
      .default('pending'),
    method: text('method', { enum: ['card', 'ach', 'wire', 'cash', 'check', 'other'] }),
    paidAt: integer('paid_at', { mode: 'timestamp_ms' }),
    // v2 M5 Stripe Connect MVP (2026-08-25) — the connected-
    // account audit-trail fields. See docs/M5-STRIPE-CONNECT.md
    // §3.5 (the `stripe_payments` table in the spec maps to the
    // existing `payments` table with these new columns; no new
    // table was created).
    stripeChargeId: text('stripe_charge_id'),
    // Stripe's processing fee for the charge (in cents). Set by
    // the payment_intent.succeeded webhook from
    // charge.balance_transaction.fee. The invoice detail page
    // shows fee + net alongside the gross amount so the SMB
    // sees the actual take-home.
    feeCents: integer('fee_cents').notNull().default(0),
    // amountCents - feeCents. Stored so the reconciliation
    // export doesn't have to recompute it every page load.
    netCents: integer('net_cents').notNull().default(0),
    // The card brand (visa, mastercard, amex, discover, etc.) +
    // last 4 digits. Set by the payment_intent.succeeded webhook
    // from charge.payment_method_details.card.{brand, last4}.
    // Surfaced in the SMB's payment history list.
    cardBrand: text('card_brand'),
    cardLast4: text('card_last4'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    invoiceIdx: index('payments_invoice_idx').on(t.invoiceId),
    // Unique partial index on stripe_charge_id — the canonical
    // dedup key for connected-account webhook retries. Two webhook
    // deliveries of the same charge.id will hit the existing-row
    // check in the handler and skip; the UNIQUE INDEX is a
    // belt-and-suspenders backstop in case the handler is changed.
    stripeChargeUniq: uniqueIndex('payments_stripe_charge_id_uniq')
      .on(t.stripeChargeId)
      .where(sql`${t.stripeChargeId} IS NOT NULL`),
  })
);

// ============================================================================
// §H. Email + Audit log
// ============================================================================

export const emailLog = sqliteTable(
  'email_log',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    customerId: text('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    prospectId: text('prospect_id').references(() => prospects.id, { onDelete: 'set null' }),
    bidId: text('bid_id').references(() => bids.id, { onDelete: 'set null' }),
    type: text('type', {
      enum: ['bid_sent', 'bid_followup', 'reengage', 'invoice_sent', 'invoice_reminder', 'welcome', 'beta_application', 'signature_request', 'signature_completed', 'team_invite', 'team_remove'],
    }).notNull(),
    subject: text('subject').notNull(),
    resendMessageId: text('resend_message_id'),
    openedAt: integer('opened_at', { mode: 'timestamp_ms' }),
    clickedAt: integer('clicked_at', { mode: 'timestamp_ms' }),
    sentAt: integer('sent_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgSentIdx: index('email_log_org_sent_idx').on(t.orgId, t.sentAt),
  })
);

// Idempotency table for the late-invoice reminder cron (week 10).
// One row per (invoice, day_bucket) pair. Cron checks this before
// sending so we never duplicate a "day-7" reminder just because the
// cron ran twice in one day. v0.8 (week 10).
export const invoiceReminders = sqliteTable(
  'invoice_reminders',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    invoiceId: text('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    /** Cadence: 1, 7, 30, 60 days past due. */
    dayBucket: text('day_bucket', { enum: ['1', '7', '30', '60'] }).notNull(),
    resendMessageId: text('resend_message_id'),
    sentAt: integer('sent_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    invoiceBucketIdx: uniqueIndex('invoice_reminders_invoice_bucket_idx').on(t.invoiceId, t.dayBucket),
    orgSentIdx: index('invoice_reminders_org_sent_idx').on(t.orgId, t.sentAt),
  })
);

/**
 * v0.12.23 (week 12) — Stale-bid follow-up idempotency table.
 *
 * Per-bid, per-day-bucket log that the stale-bid cron uses to never
 * duplicate a follow-up email. The unique index on (bid_id, day_bucket)
 * is the idempotency guard.
 *
 * Modeled on `invoice_reminders` (above) — same shape, same pattern.
 * Kept separate from `email_log` (write-only audit log, per-org
 * chronological) because follow-up idempotency is a per-bid,
 * per-bucket read pattern.
 *
 * Cadence: 3, 7, 14 days after `bids.sentAt` (and only for bids still
 * in 'sent' or 'viewed' state — won, lost, and draft bids are skipped).
 * The cron (`src/cron.ts`) drives the cadence; this table is the
 * "we already sent day-N for this bid" guard.
 */
export const bidsFollowups = sqliteTable(
  'bids_followups',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    bidId: text('bid_id')
      .notNull()
      .references(() => bids.id, { onDelete: 'cascade' }),
    /** Cadence: 3, 7, 14 days after the bid was sent. */
    dayBucket: text('day_bucket', { enum: ['3', '7', '14'] }).notNull(),
    resendMessageId: text('resend_message_id'),
    sentAt: integer('sent_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    /**
     * IA-V3 PR-F (2026-08-14): nullable. Set by
     * `convertProspectToCustomer()` when a bid is won through the
     * conversion path — the existing followup rows (which the cron
     * uses as the idempotency guard) are marked cancelled so the
     * cron still sees the row and skips the (now-meaningless) send.
     * The cron's existing per-(bid, day_bucket) idempotency check
     * doesn't need to change — the row exists, so the cron skips.
     * See migration 0034.
     */
    cancelledAt: integer('cancelled_at', { mode: 'timestamp_ms' }),
  },
  (t) => ({
    bidBucketIdx: uniqueIndex('bids_followups_bid_bucket_idx').on(t.bidId, t.dayBucket),
    orgSentIdx: index('bids_followups_org_sent_idx').on(t.orgId, t.sentAt),
  })
);

/**
 * PR C (§16.5) — Stripe event idempotency log.
 *
 * Stripe retries webhooks on 5xx. To avoid double-processing, the
 * webhook route writes a `stripe_events` row keyed by `event.id` (the
 * unique event ID from Stripe) BEFORE doing the work. If the row
 * already exists, the route returns 200 immediately (Stripe considers
 * the retry delivered). If the work throws, the row is rolled back
 * (no entry written), Stripe retries, and the work runs again.
 *
 * This is the standard "exactly-once" webhook pattern. We never read
 * this table from the UI; it's purely an audit + dedup log.
 *
 * Nullable org_id: subscription events carry the org id in
 * `metadata.orgId`, but unrelated events (e.g. `account.updated`)
 * may not. ON DELETE SET NULL so deleting an org doesn't cascade-
 * delete the audit trail.
 */
export const stripeEvents = sqliteTable(
  'stripe_events',
  {
    /** Stripe event.id (e.g. evt_1abc...). Primary key = dedup key. */
    id: text('id').primaryKey(),
    type: text('type').notNull(),
    orgId: text('org_id').references(() => organizations.id, { onDelete: 'set null' }),
    /** Raw JSON for debugging. Don't read in hot paths. */
    payload: text('payload').notNull(),
    processedAt: integer('processed_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgIdx: index('stripe_events_org_idx').on(t.orgId),
  })
);

/**
 * v4.1 PR-B (PRICING-V4.md §11.4, 2026-08-21) — Stripe metered
 * billing audit log. One row per seat-add or seat-remove event.
 * The D1 row is the SOURCE OF TRUTH — Stripe aggregates what we
 * report via the metered subscription item's `usage` field.
 *
 * See `app/migrations/0080_stripe_metered_events.sql` for the
 * table comment + the field-level rationale.
 */
/**
 * v4.1 PR-C (PRICING-V4.md §10, locked 2026-08-21) — free-migration
 * request submissions from the pricing-page carousel. One row per
 * "I'm switching from [tool]" form submission.
 *
 * See `app/migrations/0081_migration_requests.sql` for the field-
 * level rationale + the 8 competitor tools the form accepts.
 */
export const migrationRequests = sqliteTable(
  'migration_requests',
  {
    /** Synthetic ULID. Our PK. */
    id: text('id').primaryKey(),
    /** The competitor the operator is switching from (stable ID,
     *  NOT display name — future renames don't break the audit
     *  trail). One of: bookingkoala, service-autopilot,
     *  maid-central, housecall-pro, jobber, maidly, google-calendar,
     *  other. */
    currentTool: text('current_tool').notNull(),
    /** The operator's contact email (validated via the route's
     *  email regex). NOT a FK to user — migration requests can
     *  come from prospects who haven't signed up yet. */
    email: text('email').notNull(),
    /** The operator-facing CRM state. Defaults to 'pending'. The
     *  TidySuite team updates via the CRM; the route only ever
     *  inserts 'pending'. */
    status: text('status', { enum: ['pending', 'in_progress', 'completed'] })
      .notNull()
      .default('pending'),
    /** Free-form notes for the TidySuite team ("exported 247 customers
     *  via Maid Central's CSV export, scheduled import for 2026-08-25").
     *  NULL on insert; updated by the team via the CRM. */
    notes: text('notes'),
  },
  (t) => ({
    /** The TidySuite team's CRM queue filter ("show pending"). */
    statusIdx: index('migration_requests_status_idx').on(t.status, t.id),
    /** The per-tool demand signal ("which tools are operators switching
     *  from most?"). */
    toolIdx: index('migration_requests_tool_idx').on(t.currentTool),
    /** The dedup-on-resubmit query ("same email + same tool submitted
     *  twice in 24h"). */
    emailIdx: index('migration_requests_email_idx').on(t.email),
  })
);

export const stripeMeteredEvents = sqliteTable(
  'stripe_metered_events',
  {
    /** Synthetic ULID. Our PK (not the Stripe event id). */
    id: text('id').primaryKey(),
    /** Org the seat belongs to. ON DELETE CASCADE so deleting an org
     *  removes its metered history too (no orphaned billing rows). */
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    /** Stripe metered subscription item ID (si_...). Set when the
     *  metered item is created on customer.subscription.created.
     *  Null for events queued before the metered item exists
     *  (caught up by the webhook reconciliation). */
    stripeSubscriptionItemId: text('stripe_subscription_item_id'),
    /** 'seat_add' (default 1) or 'seat_remove' (default 1). */
    type: text('type', { enum: ['seat_add', 'seat_remove'] }).notNull(),
    /** Usually 1. Future polish could batch seat adds (e.g. CSV
     *  import → 50 seat adds in one shot). */
    quantity: integer('quantity').notNull().default(1),
    /** Unique key per logical event. For team-invite accept, the
     *  key is `seat-add:{orgId}:{memberId}` so a retried webhook
     *  never double-counts. */
    idempotencyKey: text('idempotency_key').notNull(),
    /** Epoch ms when the event fired (the audit trail). */
    timestamp: integer('timestamp', { mode: 'timestamp_ms' }).notNull(),
    /** When Stripe confirmed the event on the upcoming invoice.
     *  Null until the invoice webhook fires. */
    appliedAt: integer('applied_at', { mode: 'timestamp_ms' }),
    /** The invoice the event was applied to. Set on
     *  invoice.created / invoice.paid webhooks. */
    stripeInvoiceId: text('stripe_invoice_id'),
  },
  (t) => ({
    /** Per-org usage query (getCurrentMeteredUsage). */
    orgIdx: index('stripe_metered_events_org_idx').on(t.orgId, t.timestamp),
    /** UNIQUE(orgId, idempotencyKey) — retried inserts fail fast. */
    orgIdemIdx: index('stripe_metered_events_org_idem_idx').on(t.orgId, t.idempotencyKey),
    /** Per-invoice reconciliation query (webhook handler). */
    appliedIdx: index('stripe_metered_events_applied_idx').on(t.stripeInvoiceId),
  })
);

export const bidShareTokens = sqliteTable(
  'bid_share_tokens',
  {
    id: text('id').primaryKey(),
    bidId: text('bid_id')
      .notNull()
      .references(() => bids.id, { onDelete: 'cascade' }),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    /** The unguessable token. Public; the only thing the URL needs. */
    token: text('token').notNull().unique(),
    /** ISO epoch ms. */
    expiresAt: integer('expires_at').notNull(),
    /** ISO epoch ms; bumped on every GET /share/:token. */
    lastViewedAt: integer('last_viewed_at'),
    viewCount: integer('view_count').notNull().default(0),
    /** Optional label the operator can give the link (e.g. "sent to Sarah"). */
    label: text('label'),
    /** Set by the org member that created the token. */
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    revokedAt: integer('revoked_at'),
  },
  (t) => ({
    bidIdx: index('bid_share_tokens_bid_idx').on(t.bidId),
    orgIdx: index('bid_share_tokens_org_idx').on(t.orgId),
  })
);

export const auditLog = sqliteTable(
  'audit_log',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    actorId: text('actor_id').references(() => user.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    metadata: text('metadata', { mode: 'json' }).$type<Record<string, unknown>>(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgCreatedIdx: index('audit_log_org_created_idx').on(t.orgId, t.createdAt),
  })
);

// ============================================================================
// §I. Growth infra (v0.8 — week 7+)
// ============================================================================
// Trial lifecycle, usage events, support tickets, and HubSpot sync state.
// These power the conversion engine: trial health → concierge outreach →
// paid conversion. See docs/DESIGN.md §7–§8 for the full design.

/**
 * One row per meaningful user action. Powers the trial health score
 * and HubSpot Deal stage bumps. The `type` enum is the source of
 * truth for what we track; new types are added by extending the union
 * (and updating `computeTrialHealth` in src/lib/usage-events.ts).
 */
export const usageEvents = sqliteTable(
  'usage_events',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    type: text('type', {
      enum: [
        'signup',
        'login_returned',
        'profile_created',
        'customer_created',
        'building_created',
        'bid_created',
        'bid_pdf_generated',
        'bid_shared',
        'bid_status_changed',
        // Level 3 / LLM-SHIFT-PLAN.md: every "Draft with AI" click is
        // recorded so the route layer can enforce per-tier monthly
        // metering (Free 3, Solo 25, Pro 100, Business unlimited).
        'llm_bid_draft',
        // §20 / PR G: fired by POST /api/bids/:id/send. Records the
        // share-link email (Free tier) or, after PR H, the native
        // envelope creation (Business+ tier). Both modes count toward
        // the trial health score. As of 2026-08-11 the DocuSign path
        // is dropped in favor of native e-sign only — see
        // docs/PRICING-DECISION-LOG.md §3.2.
        'bid_sent',
        // v2 M2+ H1.1 polish (2026-08-17) — the H1d/H1e/H1c
        // slice closeouts deferred writing the audit log for
        // these actions because the enum didn't have the
        // variants. The polish pass added the variants + the
        // write paths.
        'oauth_account_unlinked', // H1d (H7d.10 polish) — unlink social account
        'session_revoked',         // H1e (H7d.10 polish) — revoke an active session
        'two_factor_disabled',     // H1.1 (H7d.10 polish) — disable 2FA
        'backup_codes_regenerated', // H1.1 (H7d.10 polish) — regenerate backup codes
        // v2 M2+ H8.1 (2026-08-17) — H8 email preview page events.
        // `email_composed` = a new draft was created (the compose
        // endpoint). `email_sent` = the email was sent (the send
        // endpoint). `email_cancelled` = the draft was discarded.
        // `email_drafted` = an existing draft was updated.
        'email_composed',
        'email_sent',
        'email_cancelled',
        'email_drafted',
        // v2 M2+ H8.3.x polish (2026-08-17) — `reengage_sent` is
        // fired by the `lostBidReengage` post-send hook after
        // the lost-bid re-engagement email is sent. The event
        // lets the trial-health score differentiate "operator
        // re-engaged" from "operator sent a bid".
        'reengage_sent',
        // v2 M2+ H1.1 v3 (2026-08-17) — SAML SSO audit log
        // (per §8.3.1 Q1.1.d — locked 2026-08-17). Every SAML
        // login is recorded for the activity page + the
        // security review. `sso_login` = a successful
        // CF-Auth-cookie-to-Tidy-user resolution.
        // `sso_login_failed` = the cookie was present but the
        // resolution failed (unknown aud, SSO disabled for the
        // org, email not in the org's member list, etc.). Both
        // score 0 in the trial health calc — they're
        // security-relevant, not engagement signals.
        'sso_login',
        'sso_login_failed',
        // M3.5 PR 2 (2026-08-19) — fired by `POST /api/bids/:id/schedule`
        // (the "Move to schedule" action) AFTER the customer + contract
        // + schedule_entry writes succeed. The PR shipped the event
        // string in routes/bids.ts:2416 but the enum (and the SQLite
        // CHECK constraint) omitted it — every Move-to-schedule action
        // since v0.10.9 has been silently dropping this telemetry
        // insert at the DB layer. Fixed in v0.10.41 (migration 0081
        // recreates the usage_events CHECK constraint to include it).
        'schedule_entry_created',
      ],
    }).notNull(),
    // Free-form metadata. e.g. for `bid_status_changed`: { from: 'sent', to: 'won' }.
    metadata: text('metadata', { mode: 'json' }).$type<Record<string, unknown>>(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgCreatedIdx: index('usage_events_org_created_idx').on(t.orgId, t.createdAt),
    orgTypeIdx: index('usage_events_org_type_idx').on(t.orgId, t.type),
    // v2 M2+ H3a (2026-08-16) — per-user hot path for the activity
    // page. Covers "user X's activity in the date range" +
    // the per-user breakdown card. user_id is the leading column
    // (more selective than org_id in the per-user path); created_at
    // is second (matches the ORDER BY for the page).
    // Migration 0054.
    userIdCreatedIdx: index('usage_events_user_id_idx').on(t.userId, t.createdAt),
  })
);

/**
 * v2 M2+ H9.1 (2026-08-18) — notifications table.
 *
 * Per DB-HARDEN.md §12 (H9 plan) + UI-UX-ROADMAP.md §9.2:
 *   The notification center is the user's per-row inbox. Each
 *   trigger source (per §9.4 — 11 types) creates 1 row per
 *   recipient. The bell icon's unread count + the notification
 *   center's list both read from this table.
 *
 * Why a separate table (not usageEvents):
 *   - usageEvents is org-scoped + admin-facing (the H3a activity
 *     log). notifications are user-scoped + user-facing (the
 *     notification center + the bell icon).
 *   - The notification has read_at + dismissed_at per user.
 *     usageEvents is append-only (no read state).
 *   - The notification has action_url + icon for the in-app
 *     inbox. usageEvents has no UI affordance.
 *
 * The Drizzle schema mirrors the SQL in
 * `migrations/0067_notifications.sql`. See that file for the
 * full column rationale.
 */
export const notifications = sqliteTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    // The notification type. The 12 types from §9.4
    // (role_changed, crew_clocked_in, crew_clocked_out,
    // job_assigned, bid_signed, invoice_paid, customer_message,
    // subscription_past_due, subscription_canceled, email_sent,
    // email_failed, system) + the H9.x polish types
    // (added in future H9 sub-slices).
    type: text('type', {
      enum: [
        'role_changed',
        'crew_clocked_in',
        'crew_clocked_out',
        'job_assigned',
        'bid_signed',
        'invoice_paid',
        'customer_message',
        'subscription_past_due',
        'subscription_canceled',
        'email_sent',
        'email_failed',
        'system',
      ],
    }).notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    // The heroicon name. A small fixed enum in
    // `lib/notifications.ts:NOTIFICATION_ICONS`. The H9.2
    // notification center renders the icon next to the title.
    icon: text('icon'),
    // The URL the operator navigates to when they click the
    // notification. The H9.1 recordNotification() helper
    // computes the URL from (type, related_entity_type,
    // related_entity_id). NULL = no click target (e.g. a
    // pure info notification).
    actionUrl: text('action_url'),
    // The related entity (the bid / customer / crew / invoice
    // that the notification is about). TEXT (not FK) so the
    // notification can outlive the related entity.
    relatedEntityType: text('related_entity_type'),
    relatedEntityId: text('related_entity_id'),
    // NULL = unread / not dismissed. The notification center's
    // "unread only" filter is `read_at IS NULL`. The "dismissed"
    // UI affordance is a future H9.x polish (Q9.4).
    readAt: integer('read_at', { mode: 'timestamp_ms' }),
    dismissedAt: integer('dismissed_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    // Per-user unread hot path (the bell icon's count + the
    // notification center's "unread only" filter).
    userUnreadIdx: index('notifications_user_unread_idx').on(t.userId, t.readAt),
    // Per-org chronological hot path (the activity feed
    // cross-reference + the "all notifications" filter).
    orgCreatedIdx: index('notifications_org_created_idx').on(t.orgId, t.createdAt),
  })
);

/**
 * v2 M2+ H9.1 (2026-08-18) — notification_preferences table.
 *
 * Per DB-HARDEN.md §12 (H9 plan) + UI-UX-ROADMAP.md §9.2:
 *   Per-user per-type opt-in toggles. The H9.4 settings page
 *   renders the toggle matrix (11 types × 2 channels: in-app
 *   + email). The H9.6 email fan-out helper (a future polish)
 *   reads the `email_enabled` flag + checks the org tier.
 *
 * The Drizzle schema mirrors the SQL in
 * `migrations/0068_notification_preferences.sql`. See that
 * file for the full column rationale.
 */
export const notificationPreferences = sqliteTable(
  'notification_preferences',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    type: text('type').notNull(), // 1 of the 12 types from the `notifications.type` enum
    // 0 or 1 (SQLite has no boolean). The default is 1 (enabled).
    // The H9.4 GET endpoint lazily creates the row with a
    // tier-aware default — Free + Solo get `email_enabled=0`;
    // Pro+ get `email_enabled=1`. See `getOrCreatePreferences()`
    // in `lib/notifications.ts`.
    emailEnabled: integer('email_enabled', { mode: 'boolean' }).notNull().default(true),
    inAppEnabled: integer('in_app_enabled', { mode: 'boolean' }).notNull().default(true),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    // Per-user lookup hot path (the H9.4 settings page reads
    // all of the user's preferences in 1 query).
    userIdx: index('notification_preferences_user_idx').on(t.userId),
    // The UNIQUE(user_id, type) constraint is in the SQL
    // migration; Drizzle doesn't need a separate Drizzle-level
    // unique index for the SQL constraint to take effect.
  })
);

/**
 * Daily rollup of usage events per org. Populated by the daily cron
 * from `usageEvents` so the trial-health page can read aggregates
 * without scanning the raw events table.
 */
export const usageRollups = sqliteTable(
  'usage_rollups',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    // Date as YYYY-MM-DD (string). The cron rolls up to "yesterday" so
    // the row is complete at read time.
    date: text('date').notNull(),
    // { signup: 1, profile_created: 2, bid_created: 5, ... }
    counts: text('counts', { mode: 'json' }).$type<Record<string, number>>().notNull(),
    // Distinct user IDs that triggered any event this day. Stored as
    // a JSON array of strings for simplicity (D1 doesn't have array
    // types; JSON is fine for the small N of users in beta).
    activeUsers: text('active_users', { mode: 'json' }).$type<string[]>().notNull(),
    // The trial health score (0–100) computed at rollup time.
    healthScore: integer('health_score').notNull().default(0),
  },
  (t) => ({
    orgDateIdx: index('usage_rollups_org_date_idx').on(t.orgId, t.date),
  })
);

/**
 * Trial lifecycle events. Powers the day-7/day-12 Resend email cron
 * and the audit trail of when an org moved through the funnel.
 */
export const trialEvents = sqliteTable(
  'trial_events',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    type: text('type', {
      enum: [
        'trial_started',
        'trial_health_changed',
        'trial_extended',
        'concierge_ticket_opened',
        'concierge_ticket_resolved',
        'day7_email_sent',
        'day12_email_sent',
        'trial_expired',
        'converted',
      ],
    }).notNull(),
    // Snapshot of the relevant data at the time of the event.
    // For `trial_health_changed`: { from: 30, to: 50 }
    // For `concierge_ticket_opened`: { ticketId, subject }
    metadata: text('metadata', { mode: 'json' }).$type<Record<string, unknown>>(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgCreatedIdx: index('trial_events_org_created_idx').on(t.orgId, t.createdAt),
  })
);

/**
 * Concierge support tickets. Visible in /app/admin for the TidySuite team.
 * Created by trial users via the Concierge link in the topbar.
 */
export const conciergeTickets = sqliteTable(
  'concierge_tickets',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    // Status. `open` = needs TidySuite team attention. `in_progress` =
    // someone picked it up. `resolved` = done.
    status: text('status', { enum: ['open', 'in_progress', 'resolved'] })
      .notNull()
      .default('open'),
    // Who handled it (the TidySuite team member who marked it resolved).
    resolvedBy: text('resolved_by').references(() => user.id, { onDelete: 'set null' }),
    resolvedAt: integer('resolved_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgStatusIdx: index('concierge_tickets_org_status_idx').on(t.orgId, t.status),
  })
);

/**
 * Tracks each Apollo.io lead-list build run. The CLI writes a row per
 * run with the search filters, the count of leads found, and a pointer
 * to the exported CSV. Useful for the TidySuite team to see lead-list
 * history without grepping the filesystem.
 */
export const leadListRuns = sqliteTable(
  'lead_list_runs',
  {
    id: text('id').primaryKey(),
    // Job titles to match (e.g. ["Owner", "President"]).
    jobTitles: text('job_titles', { mode: 'json' }).$type<string[]>().notNull(),
    // Industries to match (e.g. ["Janitorial", "Commercial Cleaning"]).
    industries: text('industries', { mode: 'json' }).$type<string[]>().notNull(),
    // US states to scope to (e.g. ["FL", "GA"]).
    states: text('states', { mode: 'json' }).$type<string[]>().notNull(),
    // Employee count range.
    employeeMin: integer('employee_min'),
    employeeMax: integer('employee_max'),
    // Total leads Apollo returned for this search.
    leadCount: integer('lead_count').notNull().default(0),
    // Number of leads skipped because they already exist in HubSpot.
    skippedExisting: integer('skipped_existing').notNull().default(0),
    // Number of new leads pushed to HubSpot.
    pushed: integer('pushed').notNull().default(0),
    // Path to the exported CSV.
    csvPath: text('csv_path'),
    // Notes from the operator running the job.
    notes: text('notes'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    createdIdx: index('lead_list_runs_created_idx').on(t.createdAt),
  })
);

// ============================================================================
// §J. Crew-side scheduling + timekeeping (M3 — archive/V2-M3-SCHEDULING-TIMEKEEPING.md)
// ============================================================================
// First crew-side feature. One row per scheduled job instance
// (scheduleEntries) + one row per clock-in/out cycle (timeEntries).
// Recurring contracts materialize the next 30 days of schedule entries
// on creation + nightly cron. No full RRULE parser in M3.

/**
 * A scheduled job instance: a specific crew member at a specific
 * building at a specific time. Recurring contracts materialize
 * many of these. Status lifecycle:
 *   scheduled → in_progress → completed
 *                       ↘  skipped
 *                       ↘  cancelled
 *
 * `contractId` and `recurringRuleId` are nullable + string-typed
 * (no FK) because:
 *   - `contracts` ships in M1 (closed loop) — FK landing later.
 *   - `recurring_rules` is a future table (M3.5+) — same story.
 * M3 writes them as plain strings; M3.5+ adds the FK columns.
 */
export const scheduleEntries = sqliteTable(
  'schedule_entries',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    buildingId: text('building_id')
      .notNull()
      .references(() => buildings.id, { onDelete: 'cascade' }),
    crewUserId: text('crew_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    startAt: integer('start_at', { mode: 'timestamp_ms' }).notNull(),
    endAt: integer('end_at', { mode: 'timestamp_ms' }).notNull(),
    status: text('status', {
      enum: ['scheduled', 'in_progress', 'completed', 'skipped', 'cancelled'],
    })
      .notNull()
      .default('scheduled'),
    notes: text('notes'),
    // FK to contracts (v2 M1 PR4, 2026-08-15) — real FK added in
    // migration 0041. ON DELETE SET NULL: deleting a contract
    // detaches it from the schedule entries (the entries stay
    // valid; the dispatch UI just shows no contract link).
    contractId: text('contract_id').references(() => contracts.id, { onDelete: 'set null' }),
    // FK to recurring_rules (M3.5+). String for now, FK added later.
    recurringRuleId: text('recurring_rule_id'),
    /**
     * v2 M1 PR3 (2026-08-14) — schedule_entries.crew_id (per
     * V2-M1.md §10.0 Q4.2). Nullable: the lead-only flow
     * (crewUserId set, crewId null) is still valid for solo jobs.
     * When set, the dispatch UI shows the crew (with the
     * per-assignment crew-membership snapshot from
     * `crew_membership_history`) by default. Soft pointer — no
     * FK in v1; v2 can add the FK once the migration is verified.
     * Migration 0039.
     */
    crewId: text('crew_id'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgDateIdx: index('idx_schedule_entries_org_date').on(t.orgId, t.startAt),
    crewIdx: index('idx_schedule_entries_crew').on(t.crewUserId, t.startAt),
    buildingIdx: index('idx_schedule_entries_building').on(t.buildingId, t.startAt),
    // v2 M1 PR4 (2026-08-15): contract FK index (migration 0041).
    // Covers the per-contract schedule list query (contract detail
    // popup's "this week's visits" section).
    contractIdx: index('idx_schedule_entries_contract').on(t.contractId),
  })
);

/**
 * v2 M1 PR3 (2026-08-14) — Crews (per V2-M1.md §10.0 Q4.1 + Q4.4).
 * A named group of users that can be assigned to
 * schedule_entries (jobs). The lead of the crew is
 * `default_lead_user_id` (the lead rotates per-job in v2; v1
 * just uses this as the default for new dispatches).
 *
 * Migration 0038. No data migration — Q4.4 locked: NO default
 * crew created on migration.
 */
export const crews = sqliteTable(
  'crews',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /**
     * v2 M1 PR3 — default lead for new dispatches. Nullable: a
     * crew can exist without a lead (the dispatch UI will require
     * picking one per-job). FK is ON DELETE SET NULL because
     * removing a lead user shouldn't cascade-delete the crew.
     */
    defaultLeadUserId: text('default_lead_user_id').references(() => user.id, { onDelete: 'set null' }),
    /**
     * v2 M1 PR3 — hex color for the crew chip on the schedule +
     * dispatch views. v1 stores the chosen color; the UI
     * auto-picks a brand-palette color on create if the user
     * doesn't pick one. NULL is allowed (defaults to --primary).
     */
    color: text('color'),
    /**
     * M3.5 (M3.5-FIELD-OPS.md §3.4 + §1.3) — soft override of the
     * 5-member crew cap. 0 (default) = enforce the cap; 1 = lift
     * the cap (UI shows a warning, no hard block). Reversible.
     * Owner/admin-only flip via POST /api/crews/:id/size-override
     * (audit-logged). See migration 0072.
     */
    sizeOverride: integer('size_override').notNull().default(0),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgIdx: index('idx_crews_org').on(t.orgId),
  })
);

/**
 * v2 M1 PR3 (2026-08-14) — Crew membership (current state only).
 * Per V2-M1.md §10.0 Q4.1: a user can be on at most ONE crew at
 * a time. Enforced at the DB level by `UNIQUE(user_id)` (the
 * `userUnique` index below). The "Unassigned" bucket (people
 * with no row here) is a real, queryable view.
 *
 * When a user moves crews: the old row is moved to
 * `crew_membership_history` (left_at = now()) and a NEW row is
 * inserted for the new crew. This is a DELETE + INSERT pair (not
 * an UPDATE) because the UNIQUE constraint prevents moving a
 * user to a different crew via UPDATE alone.
 *
 * Migration 0038.
 */
export const crewMembers = sqliteTable(
  'crew_members',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
    crewId: text('crew_id').notNull().references(() => crews.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
    /**
     * v2 M1 PR3 — 'lead' or 'member'. v1 doesn't enforce a
     * "one lead per crew" rule — a crew can have 0 or N leads.
     * The dispatch UI defaults the job lead to the first 'lead'
     * member if any exist, else the crew's default_lead_user_id,
     * else requires manual selection.
     */
    role: text('role', { enum: ['lead', 'member'] }).notNull().default('member'),
    /**
     * v2 M1 PR3 — the moment the user joined this crew. Updated
     * on hot-swap (the OLD row goes to history, this row gets a
     * new joined_at when the user joins a different crew).
     */
    joinedAt: integer('joined_at', { mode: 'timestamp_ms' }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    /**
     * v2 M1 PR3 (Q4.1) — UNIQUE(user_id) enforces "exactly one
     * crew per user" at the DB level. The app layer catches the
     * UNIQUE violation and surfaces it as a 409 to the client.
     */
    userUnique: uniqueIndex('crew_members_user_unique').on(t.userId),
    crewIdx: index('idx_crew_members_crew').on(t.crewId),
    orgIdx: index('idx_crew_members_org').on(t.orgId),
  })
);

/**
 * v2 M1 PR3 (2026-08-14) — Crew membership history (per
 * V2-M1.md §10.0 Q4.1a Option C). Every crew add/remove writes
 * a row. The OLD `crew_members` row gets `left_at = now()` and
 * is moved to history; a NEW `crew_members` row is created for
 * the new crew. The historical record is immutable (no UPDATEs,
 * only INSERTs).
 *
 * Why: a user might be on Crew A for a job, then move to Crew B.
 * The schedule entry for that job stores crew_id = A, and the
 * "who was on that crew at the time" question is answered by
 * range-joining `crew_membership_history` rows that overlap the
 * job's start_at. The per-assignment snapshot is rendered in
 * the order they were when the job was assigned.
 *
 * Migration 0038b.
 */
export const crewMembershipHistory = sqliteTable(
  'crew_membership_history',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
    /**
     * v2 M1 PR3 — FK is ON DELETE SET NULL (not CASCADE) so the
     * history row survives crew deletion. Queries that join
     * history→crews need to LEFT JOIN to handle the null case.
     */
    crewId: text('crew_id').references(() => crews.id, { onDelete: 'set null' }),
    userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['lead', 'member'] }).notNull().default('member'),
    /**
     * v2 M1 PR3 — the moment the user joined this crew (snapshot
     * of the joined_at value from crew_members at the time of
     * the move).
     */
    joinedAt: integer('joined_at', { mode: 'timestamp_ms' }).notNull(),
    /**
     * v2 M1 PR3 — the moment the user left this crew. NULL =
     * currently active membership (rare — only when a backfill
     * import adds an active row; normally the active row is in
     * `crew_members`, not here).
     */
    leftAt: integer('left_at', { mode: 'timestamp_ms' }),
  },
  (t) => ({
    /**
     * v2 M1 PR3 — composite indexes for the range-join queries
     * (per §10.0 Q4.1a):
     *   - "where was this user on date X?" — (org, user, left_at)
     *   - "who was on this crew at time X?" — (org, crew, joined_at)
     */
    userIdx: index('idx_crew_membership_history_user').on(t.orgId, t.userId, t.leftAt),
    crewIdx: index('idx_crew_membership_history_crew').on(t.orgId, t.crewId, t.joinedAt),
  })
);

/**
 * A clock-in/out cycle. Created by the crew via /app/crew.
 * Optionally linked to a schedule_entry (nullable: ad-hoc clock-ins
 * are allowed for off-schedule work). GPS fields are stored as
 * REAL for sub-meter accuracy; the geofence check is Haversine on
 * the server after the client posts lat/lng.
 *
 * `geofencePass`:
 *   1 = inside the geofence at clock-in (passed)
 *   0 = outside the geofence (failed)
 *   null = not checked (radius=0 disabled, or force-clock-in)
 *
 * `photoR2Key` is in the M3 schema but M3 UI doesn't capture yet —
 * M4 (checklists + native iOS) wires the camera.
 */
export const timeEntries = sqliteTable(
  'time_entries',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    scheduleEntryId: text('schedule_entry_id').references(
      (): AnySQLiteColumn => scheduleEntries.id,
      { onDelete: 'set null' }
    ),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    buildingId: text('building_id').references(
      (): AnySQLiteColumn => buildings.id,
      { onDelete: 'set null' }
    ),
    clockInAt: integer('clock_in_at', { mode: 'timestamp_ms' }).notNull(),
    clockOutAt: integer('clock_out_at', { mode: 'timestamp_ms' }),
    clockInLat: real('clock_in_lat'),
    clockInLng: real('clock_in_lng'),
    clockOutLat: real('clock_out_lat'),
    clockOutLng: real('clock_out_lng'),
    geofencePass: integer('geofence_pass'),
    photoR2Key: text('photo_r2_key'),
    notes: text('notes'),
    // v2 M1 PR1c (2026-08-14) — per Q1.2 (locked). NULL +
    // clockOutAt IS NOT NULL = pending approval. The
    // "This week" widget on the Team Overview reads this
    // column. The approval ACTION itself is a follow-up
    // PR (not PR1c scope). Migration 0036.
    approvedAt: integer('approved_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgUserIdx: index('idx_time_entries_org_user').on(t.orgId, t.userId, t.clockInAt),
    scheduleIdx: index('idx_time_entries_schedule').on(t.scheduleEntryId),
  })
);

// ============================================================================
// §K. Dashboard v2 (DASHBOARD-V2.md) — per-org layout persistence
// ============================================================================
// One row per org. The `layout_json` blob stores the v1 widget
// arrangement + future drag-and-drop state. v1 ships with a fixed
// default layout (the 6 widgets in the 12-col positions from
// DASHBOARD-V2.md §"Data widget row") and the v1 PR 1 has no
// editor — this row exists so the v2 editor lands without a
// migration. The blob shape is documented in DASHBOARD-V2.md
// §"Data model" so changes are versioned.

export const dashboardLayouts = sqliteTable(
  'dashboard_layouts',
  {
    orgId: text('org_id')
      .primaryKey()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    layoutJson: text('layout_json').notNull(),
    updatedBy: text('updated_by').references(() => user.id, { onDelete: 'set null' }),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    updatedByIdx: index('idx_dashboard_layouts_updated_by').on(t.updatedBy),
  })
);

/**
 * PR 3 (2026-08-13) — Chat session for the Bid Generator.
 *
 * The "Build with chat" entry point walks the operator through 11
 * questions one at a time, building a bid draft. This row is the
 * per-session state container so the operator can close the tab
 * mid-chat and resume from where they left off.
 *
 * Lifecycle:
 *   1. Operator opens /app/pipeline/bids/chat. The page looks for
 *      an in-progress session for this (org, user) — if one exists,
 *      resume from `currentStep`. Otherwise create a new row.
 *   2. Each Next button POSTs {sessionId, step, answer} to
 *      /api/bids/chat/step. The endpoint validates the answer,
 *      updates `currentStep` + `answersJson`, returns the next step.
 *   3. On the last step (Review, step 10), the endpoint creates a
 *      bid via the existing draft-from-preview pattern, sets
 *      `createdBidId`, and returns the redirect URL.
 *
 * Mode:
 *   'programmatic' (PR 3, this commit) — deterministic, no LLM.
 *   'llm' (PR 4, deferred) — same session, but the answer extraction
 *     is LLM-driven.
 *
 * Why answers_json (TEXT) instead of typed columns per question:
 *   - 11 questions with heterogeneous answer types (string, number,
 *     array of strings). A column-per-question schema is rigid.
 *   - SQLite has no native JSON type; TEXT + a validation layer on
 *     read is the standard pattern. Same as `bids.show_sub_categories`
 *     (migration 0026).
 *
 * Indexes:
 *   - (org_id, user_id) — lookup the active session for a user.
 *   - (org_id, updated_at) — list / cleanup old sessions.
 */
export const chatSessions = sqliteTable(
  'chat_sessions',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    currentStep: integer('current_step').notNull().default(0),
    mode: text('mode', { enum: ['programmatic', 'llm'] })
      .notNull()
      .default('programmatic'),
    answersJson: text('answers_json').notNull().default('{}'),
    createdBidId: text('created_bid_id').references(() => bids.id, { onDelete: 'set null' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    orgUserIdx: index('chat_sessions_org_user_idx').on(t.orgId, t.userId),
    orgUpdatedIdx: index('chat_sessions_org_updated_idx').on(t.orgId, t.updatedAt),
  })
);

// ============================================================================
// §L. Service providers (H2 in DB-HARDEN)
// ============================================================================
//
// Service Providers (SPs) are a NEW user type — NOT better-auth
// users. They have a separate lifecycle (invited -> active ->
// deactivated), a separate credential store (argon2id), a
// separate session store (tidy_sp_session cookie), a separate
// audit log (7-year retention for compliance), and scoped access
// to specific jobs. See DB-HARDEN.md §2.3 + §2.4 for the full
// design rationale + the Q2.1-Q2.4 locked decisions.
//
// Why NOT reuse better-auth's user table:
//   The SP lifecycle is fundamentally different. A better-auth
//   user is a full org member with role-based access to
//   everything in the org; an SP is a scoped external party who
//   should ONLY see the jobs they're assigned to. Forcing SPs
//   through better-auth would mean either (a) creating a fake
//   "viewer" role for them (gives them org-wide read access —
//   too broad), or (b) building a parallel auth system anyway
//   (more work, more risk). This section ships the parallel
//   system up front. Migration 0048.

// ---- §L.1 service_providers — the SP table itself -----------------------

/**
 * v2 M2+ H2a (2026-08-16) — Service Providers.
 *
 * One row per SP across all orgs. The UNIQUE(org_id, email)
 * constraint means the same email CAN be invited to two
 * different orgs as two different SPs (the natural model — a
 * cleaner might work for 2 cleaning companies). Within a
 * single org, the email is the unique identifier.
 *
 * status: 'invited' (invite email sent, no password yet),
 *         'active' (password set, signed in at least once),
 *         'deactivated' (org admin marked inactive; sessions
 *         revoked but the row stays for audit history).
 *
 * role: the SP's JOB role (cleaner/plumber/electrician/other).
 * NOT a Tidy role (those are owner/admin/manager/accountant/
 * member/crew/viewer in `Role`). The SP has no Tidy role and
 * no app-level permissions beyond their per-job scope.
 *
 * Migration 0048.
 */
export const serviceProviders = sqliteTable(
  'service_providers',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    name: text('name').notNull(),
    phone: text('phone'),
    role: text('role', {
      enum: ['cleaner', 'plumber', 'electrician', 'other'],
    }).notNull(),
    status: text('status', {
      enum: ['invited', 'active', 'deactivated'],
    })
      .notNull()
      .default('invited'),
    invitedByUserId: text('invited_by_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    invitedAt: integer('invited_at', { mode: 'timestamp_ms' }).notNull(),
    activatedAt: integer('activated_at', { mode: 'timestamp_ms' }),
    deactivatedAt: integer('deactivated_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    /**
     * Per-org uniqueness: the same email CAN be invited to
     * different orgs as different SPs, but within one org the
     * email identifies exactly one SP. Mirrors the SQL
     * UNIQUE constraint in migration 0048.
     */
    orgEmailUnique: uniqueIndex('service_providers_org_email_unique').on(
      t.orgId,
      t.email
    ),
    /** Per-org list-page hot path. */
    orgIdx: index('service_providers_org_id_idx').on(t.orgId),
    /** Status filter hot path ("show me all invited SPs"). */
    statusIdx: index('service_providers_status_idx').on(t.status),
  })
);

// ---- §L.2 service_provider_credentials — the password store -------------

/**
 * v2 M2+ H2a — SP credentials.
 *
 * One row per active SP. NOT created at invite time — the
 * password row is inserted on the SP's first successful
 * onboard (when they set their password at /app/sp-onboard).
 * Until then, the SP is in 'invited' status with no row here
 * (the invite token in service_provider_invites is the
 * onboarding credential).
 *
 * The hash is argon2id (the H2b spec choice). The format is
 * `$argon2id$v=19$m=65536,t=3,p=4$<salt>$<hash>` — a
 * self-describing string. We store the FULL encoded string
 * so the verify path doesn't need to know the parameters.
 *
 * failed_attempts: consecutive failed sign-ins. When it
 * crosses 5 (per the same 5-failed/10-min rule as better-auth
 * users, see lib/auth-rate-limit.ts), locked_until is set
 * for 15 minutes.
 *
 * Migration 0048.
 */
export const serviceProviderCredentials = sqliteTable(
  'service_provider_credentials',
  {
    /** 1:1 with service_providers. PK is the SP id. */
    serviceProviderId: text('service_provider_id')
      .primaryKey()
      .references(() => serviceProviders.id, { onDelete: 'cascade' }),
    passwordHash: text('password_hash').notNull(),
    lastLoginAt: integer('last_login_at', { mode: 'timestamp_ms' }),
    failedAttempts: integer('failed_attempts').notNull().default(0),
    lockedUntil: integer('locked_until', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  }
);

// ---- §L.3 service_provider_assignments — the per-job access list ---------

/**
 * v2 M2+ H2a — SP assignments.
 *
 * The access control. An SP is scoped to (job_type, job_id,
 * scope) tuples. The /api/sp/jobs endpoint queries this table
 * filtered by the SP's id and returns the list.
 *
 * job_type: 'cleaning' | 'maintenance' | 'inspection' |
 * 'other'. The job_id alone is not enough to look up the job
 * (different job_types may live in different tables in the
 * future). job_type+job_id is the (table, pk) coordinate.
 *
 * scope: 'read_only' (SP sees the job but cannot interact),
 * 'scheduling_only' (clock in/out, no notes/photos), or 'full'
 * (default — see, clock, notes, photos, complete).
 *
 * UNIQUE(sp, job_type, job_id): an SP is either assigned to
 * a job or not. The route handler catches the UNIQUE violation
 * and surfaces it as a 409.
 *
 * Migration 0048.
 */
export const serviceProviderAssignments = sqliteTable(
  'service_provider_assignments',
  {
    id: text('id').primaryKey(),
    serviceProviderId: text('service_provider_id')
      .notNull()
      .references(() => serviceProviders.id, { onDelete: 'cascade' }),
    jobType: text('job_type', {
      enum: ['cleaning', 'maintenance', 'inspection', 'other'],
    }).notNull(),
    /** FK enforced at the app layer (polymorphic). */
    jobId: text('job_id').notNull(),
    scope: text('scope', {
      enum: ['read_only', 'scheduling_only', 'full'],
    })
      .notNull()
      .default('full'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    /**
     * UNIQUE(sp, job_type, job_id): an SP is either assigned
     * to a job or not. The route handler catches the UNIQUE
     * violation and surfaces it as a 409.
     */
    spJobUnique: uniqueIndex(
      'service_provider_assignments_sp_job_unique'
    ).on(t.serviceProviderId, t.jobType, t.jobId),
    /** "What jobs are assigned to this SP?" hot path. */
    spIdx: index('service_provider_assignments_sp_id_idx').on(
      t.serviceProviderId
    ),
    /** "Who's assigned to this job?" reverse lookup. */
    jobIdx: index('service_provider_assignments_job_idx').on(
      t.jobType,
      t.jobId
    ),
  })
);

// ---- §L.4 service_provider_audit_log — the SP's actions -----------------

/**
 * v2 M2+ H2a — SP audit log.
 *
 * Separate from usageEvents (13-month retention for product
 * analytics) and from auditLog (sparse, 1 writer, product-
 * internal). SP actions need 7-year retention for compliance
 * (regulators + insurance audits).
 *
 * Every SP action writes a row here. The H3 activity page
 * reads this table to render the SP slice of the org-wide
 * activity timeline.
 *
 * action: a stable enum — 'login' | 'password_set' |
 * 'job_viewed' | 'clock_in' | 'clock_out' | 'note_added' |
 * 'photo_uploaded' | 'job_completed' | 'session_revoked' |
 * 'deactivated'. New actions are added in later slices as the
 * SP feature surface grows.
 *
 * metadata: JSON. Common keys: 'ip', 'userAgent', 'geo' (the
 * SP's geolocation, populated when they grant permission on
 * the dashboard for the clock-in geofence check in H2d).
 *
 * The org_id is DENORMALIZED for fast org-scoped queries
 * (the H3 page's "Service provider actions" scope filter).
 * Without this, the org-scoped query would JOIN through
 * service_providers. The denormalized org_id is updated
 * atomically with the SP's other fields — see the
 * writeServiceProviderAuditLog helper in H2b.
 *
 * Migration 0048.
 */
export const serviceProviderAuditLog = sqliteTable(
  'service_provider_audit_log',
  {
    id: text('id').primaryKey(),
    /**
     * RESTRICT on delete: we keep the audit log even when the
     * SP is hard-deleted (rare; the audit log is the compliance
     * record). Deactivations don't delete the SP, so the FK
     * still resolves.
     */
    serviceProviderId: text('service_provider_id')
      .notNull()
      .references(() => serviceProviders.id, { onDelete: 'restrict' }),
    /** Denormalized for fast org-scoped queries. */
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    action: text('action').notNull(),
    /** 'job' | 'building' | 'note' | 'photo' | null. */
    targetType: text('target_type'),
    /** Polymorphic FK (validated at the app layer). */
    targetId: text('target_id'),
    metadata: text('metadata'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    /** "Show me this SP's activity" hot path. */
    spIdx: index('service_provider_audit_log_sp_id_idx').on(
      t.serviceProviderId
    ),
    /**
     * "Show me all SP activity for this org" hot path.
     * Composite with created_at for the date-range query.
     */
    orgIdx: index('service_provider_audit_log_org_id_idx').on(
      t.orgId,
      t.createdAt
    ),
    /** Date-range query on the activity page's default 7d filter. */
    createdAtIdx: index('service_provider_audit_log_created_at_idx').on(
      t.createdAt
    ),
  })
);

// ---- §L.5 service_provider_invites — the invite tokens ------------------

/**
 * v2 M2+ H2a — SP invite tokens.
 *
 * The onboarding credential. An org admin POSTs to
 * /api/service-providers/invite (H2c); the route creates a
 * row here with a 32-char base64url token, sends an email
 * with the link /app/sp-onboard?token=... (the email send is
 * the SEND-THE-EMAIL hard rule — wired in H2c, not H2a).
 *
 * The SP clicks the link, the onboard page reads the token
 * and looks up the row here. On successful password set, the
 * row is deleted (single-use token). Tokens expire after 7
 * days (same window as better-auth's email verification).
 *
 * Migration 0048.
 */
export const serviceProviderInvites = sqliteTable(
  'service_provider_invites',
  {
    id: text('id').primaryKey(),
    serviceProviderId: text('service_provider_id')
      .notNull()
      .references(() => serviceProviders.id, { onDelete: 'cascade' }),
    /** Denormalized for the org-scoped "pending invites" view. */
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    /**
     * 32-char base64url token (256 bits of entropy). UNIQUE
     * so the onboard page can look up the invite by token in
     * O(1). A re-invite (resending the email) must DELETE the
     * old row + INSERT a new one (not UPDATE the token) or
     * the route will fail with a UNIQUE violation. H2c
     * handles this.
     */
    token: text('token').notNull().unique(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    /** created_at + INVITE_TTL_DAYS (7) in ms. */
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    /** NULL until the SP completes onboarding. */
    acceptedAt: integer('accepted_at', { mode: 'timestamp_ms' }),
  },
  (t) => ({
    /** "Find the invite by token" hot path. */
    tokenIdx: index('service_provider_invites_token_idx').on(t.token),
    /** "Show me all pending invites for this org" hot path. */
    orgIdx: index('service_provider_invites_org_id_idx').on(t.orgId),
  })
);

// ---- §L.6 service_provider_sessions — the session store -----------------

/**
 * v2 M2+ H2a — SP sessions.
 *
 * The SP's auth session. The /api/sp/login endpoint creates
 * a row here; subsequent /api/sp/* requests look it up by
 * the session id (which is in the tidy_sp_session cookie).
 *
 * Separate from better-auth's `session` table because the SP
 * is NOT a better-auth user. The cookie name is
 * `tidy_sp_session` (vs better-auth's `tidy_session`), so the
 * two don't collide. The `requireServiceProvider` middleware
 * (H2b) reads ONLY `tidy_sp_session`; the `requireAuth`
 * middleware reads ONLY `tidy_session`. A browser with both
 * cookies (impossible in practice) would have its access
 * scoped to whichever middleware ran first.
 *
 * The token column is a 32-char base64url string (256 bits).
 * It's the part of the cookie that's looked up on every
 * request; the cookie is a bare token (no signing — the
 * token itself is unguessable). expires_at defaults to
 * now() + 30 days (same as better-auth's session TTL).
 *
 * last_active_at: updated on every authenticated request
 * (cheap — the middleware does a single UPDATE on every
 * /api/sp/* call). Used to compute "X minutes ago" on the
 * session list.
 *
 * Migration 0048.
 */
export const serviceProviderSessions = sqliteTable(
  'service_provider_sessions',
  {
    id: text('id').primaryKey(),
    serviceProviderId: text('service_provider_id')
      .notNull()
      .references(() => serviceProviders.id, { onDelete: 'cascade' }),
    /** The bare 32-char base64url session token. UNIQUE. */
    token: text('token').notNull().unique(),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    /** The request IP at login time. */
    ip: text('ip'),
    /** The request UA at login time. */
    userAgent: text('user_agent'),
    /** Updated on every authenticated request. */
    lastActiveAt: integer('last_active_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    /** "Look up the session by token" hot path. */
    tokenIdx: index('service_provider_sessions_token_idx').on(t.token),
    /**
     * "Show me all sessions for this SP" hot path on the
     * /app/sp/settings/sessions page + the "revoke all
     * other sessions" action.
     */
    spIdx: index('service_provider_sessions_sp_id_idx').on(
      t.serviceProviderId
    ),
  })
);

// ---- §L.5 service_provider_clock_events — the SP's clock-in/out state ----

/**
 * v2 M2+ H2f.1 (2026-08-16) — SP clock events.
 *
 * Per DB-HARDEN.md §2.16.1 (H2f plan, locked 2026-08-16):
 *   The clock-in / clock-out state for an SP's assignment.
 *   A row is created at clock-in (clock_in_at=now, clock_out_at=NULL)
 *   and updated at clock-out (clock_out_at=now). The partial UNIQUE
 *   index on (assignment_id) WHERE clock_out_at IS NULL enforces
 *   "only one open clock event per assignment" — the second
 *   clock-in attempt gets a 409.
 *
 * Why a new table (not audit-log-derived):
 *   Owners need to answer "what did Mike do on Tuesday at
 *   123 Main St?" in one indexed query, not by parsing
 *   JSON from the audit log. The audit log stays for
 *   compliance; this table is for product analytics + the
 *   operator's "verify what was done" view (H3 will use
 *   it as the primary clock-events source).
 *
 * Denormalized fields (org_id, building_id):
 *   - org_id: per-org + per-day queries (the H3 hot path)
 *   - building_id: per-building + per-day queries
 *   Without the denormalization, the query would JOIN
 *   through service_providers + service_provider_assignments
 *   + the polymorphic job table (schedule_entries OR bids).
 *   With it, the query is a single-table scan.
 *
 * Migration 0052.
 */
export const serviceProviderClockEvents = sqliteTable(
  'service_provider_clock_events',
  {
    id: text('id').primaryKey(),
    serviceProviderId: text('service_provider_id')
      .notNull()
      .references(() => serviceProviders.id, { onDelete: 'cascade' }),
    serviceProviderAssignmentId: text('service_provider_assignment_id')
      .notNull()
      .references(() => serviceProviderAssignments.id, { onDelete: 'cascade' }),
    /** Denormalized for fast org-scoped queries. */
    orgId: text('org_id').notNull(),
    /**
     * Denormalized building_id. Nullable because the
     * clock event is created from the assignment; the
     * route handler resolves the building at insert time.
     * For jobs without a building (rare — the UI enforces
     * buildingId on bid/creation), the value is null.
     */
    buildingId: text('building_id'),
    /** Polymorphic job reference. Mirrors service_provider_assignments. */
    jobType: text('job_type', {
      enum: ['cleaning', 'maintenance', 'inspection', 'other'],
    }).notNull(),
    jobId: text('job_id').notNull(),
    /** Set at insert (clock-in time). Always non-null. */
    clockInAt: integer('clock_in_at', { mode: 'timestamp_ms' }).notNull(),
    /** NULL while the event is open. Set on clock-out. */
    clockOutAt: integer('clock_out_at', { mode: 'timestamp_ms' }),
    /**
     * Source of the event. v1 only has 'sp_manual' (the
     * SP clicked the button). Future 'system' (auto-clock
     * on geofence enter) or 'admin' (org admin adjusted)
     * are possible.
     */
    source: text('source', {
      enum: ['sp_manual', 'system', 'admin'],
    })
      .notNull()
      .default('sp_manual'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    /**
     * Partial UNIQUE on (assignment_id) WHERE clock_out_at IS NULL.
     * Enforces "only one open clock event per assignment."
     * The second clock-in attempt fails with a UNIQUE
     * violation; the route handler catches it and
     * surfaces a 409. Mirrors the H2c UNIQUE pattern
     * on service_provider_assignments.
     *
     * Drizzle's uniqueIndex doesn't support partial indexes
     * directly; we use `sql` for the WHERE clause.
     */
    openUnique: uniqueIndex('service_provider_clock_events_open_unique')
      .on(t.serviceProviderAssignmentId)
      .where(sql`clock_out_at IS NULL`),
    /** "Show me all clock events for this SP" hot path. */
    spIdx: index('service_provider_clock_events_sp_id_idx').on(t.serviceProviderId),
    /** "Latest event for this assignment" hot path (the GET endpoint). */
    assignmentIdx: index('service_provider_clock_events_assignment_id_idx').on(
      t.serviceProviderAssignmentId
    ),
    /** "Per-org per-day" H3 hot path. */
    orgClockInIdx: index('service_provider_clock_events_org_clock_in_idx').on(
      t.orgId,
      t.clockInAt
    ),
    /** "Per-building per-day" report hot path. */
    buildingClockInIdx: index(
      'service_provider_clock_events_building_clock_in_idx'
    ).on(t.buildingId, t.clockInAt),
  })
);

// ---- §L.6 service_provider_notes — the SP's job notes --------------------

/**
 * v2 M2+ H2f.2 (2026-08-16) — SP job notes.
 *
 * Per DB-HARDEN.md §2.16.2 (H2f plan, locked 2026-08-16):
 *   The SP can add a free-form note to a job (e.g. "Front
 *   door lock was jammed, customer has been notified").
 *   Notes are append-only (no edit / no delete in v1 — the
 *   audit log captures who said what when, and editing would
 *   undermine that). The list is shown newest-first on the
 *   job detail page.
 *
 * Why a separate table (not on schedule_entries.notes):
 *   - schedule_entries.notes is operator-only (the member
 *     writes it). service_provider_notes is SP-only. The
 *     two roles see different notes, and conflating them
 *     would leak the SP's voice into the operator's
 *     planning view.
 *   - Polymorphic: notes live on the assignment (which may
 *     be cleaning OR another job type), not on the
 *     schedule_entry directly. Same pattern as
 *     service_provider_clock_events.
 *
 * Why denormalize org_id:
 *   Same H3 hot-path argument as clock_events. "Show me
 *   every note this org has" is a single-table scan.
 *
 * Migration 0053.
 */
export const serviceProviderNotes = sqliteTable(
  'service_provider_notes',
  {
    id: text('id').primaryKey(),
    serviceProviderId: text('service_provider_id')
      .notNull()
      .references(() => serviceProviders.id, { onDelete: 'cascade' }),
    serviceProviderAssignmentId: text('service_provider_assignment_id')
      .notNull()
      .references(() => serviceProviderAssignments.id, { onDelete: 'cascade' }),
    /** Denormalized for fast org-scoped queries. */
    orgId: text('org_id').notNull(),
    /** The note body. 1-2000 chars (enforced at the route layer). */
    body: text('body').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    /** "Show me all notes for this SP" hot path. */
    spIdx: index('service_provider_notes_sp_id_idx').on(t.serviceProviderId),
    /** "Latest notes for this assignment" hot path (the GET endpoint). */
    assignmentIdx: index('service_provider_notes_assignment_id_idx').on(
      t.serviceProviderAssignmentId
    ),
    /** "Per-org per-day notes" H3 hot path. */
    orgCreatedIdx: index('service_provider_notes_org_created_idx').on(t.orgId, t.createdAt),
  })
);

// ---- §L.7 service_provider_photos — the SP's job photos -----------------

/**
 * v2 M2+ H2f.2 (2026-08-16) — SP job photos.
 *
 * Per DB-HARDEN.md §2.16.2 (H2f plan, locked 2026-08-16):
 *   The SP can upload photos of a job (e.g. before/after
 *   cleaning shots, the broken faucet, the completed work).
 *   The photo bytes live in the TIDY_ASSETS R2 bucket; this
 *   table is the metadata index.
 *
 * `status` lifecycle:
 *   - 'uploaded' (default): the Worker streamed the bytes
 *     to R2 + wrote the row in one step. The photo is
 *     immediately viewable.
 *   - 'pending': reserved for the future pre-signed URL
 *     flow (AR spatial scanner, post-H2). NOT used in
 *     v1 — every row is 'uploaded' immediately. The
 *     column exists so the schema doesn't need a
 *     migration when AR lands.
 *
 * `r2_key` is the canonical R2 path: `sp-photos/{orgId}/{spId}/{photoId}-{filename}`.
 * The orgId prefix enables per-org lifecycle policies
 * (delete all photos when an org is deleted).
 *
 * Why denormalize org_id:
 *   Same H3 hot-path argument as notes + clock events.
 *
 * Migration 0053.
 */
export const serviceProviderPhotos = sqliteTable(
  'service_provider_photos',
  {
    id: text('id').primaryKey(),
    serviceProviderId: text('service_provider_id')
      .notNull()
      .references(() => serviceProviders.id, { onDelete: 'cascade' }),
    serviceProviderAssignmentId: text('service_provider_assignment_id')
      .notNull()
      .references(() => serviceProviderAssignments.id, { onDelete: 'cascade' }),
    /** Denormalized for fast org-scoped queries. */
    orgId: text('org_id').notNull(),
    /** Canonical R2 path. The public URL is built from this via lib/r2.ts. */
    r2Key: text('r2_key').notNull(),
    /** Original filename from the upload (for display). */
    filename: text('filename'),
    /** Content-Type the SP uploaded (e.g. "image/jpeg"). */
    contentType: text('content_type'),
    /** File size in bytes (for the UI's "1.2 MB" display). */
    sizeBytes: integer('size_bytes'),
    /**
     * Upload lifecycle. 'pending' is reserved for the
     * future pre-signed AR flow; v1 is always 'uploaded'.
     */
    status: text('status', { enum: ['pending', 'uploaded'] })
      .notNull()
      .default('uploaded'),
    /**
     * When the bytes hit R2. Same as createdAt in v1
     * (because the streaming flow uploads + writes in
     * one step). Kept separate so the future pre-signed
     * flow can record "presigned at" vs "actually
     * uploaded at" distinctly.
     */
    uploadedAt: integer('uploaded_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    /** "Show me all photos for this SP" hot path. */
    spIdx: index('service_provider_photos_sp_id_idx').on(t.serviceProviderId),
    /** "Latest photos for this assignment" hot path (the GET endpoint). */
    assignmentIdx: index('service_provider_photos_assignment_id_idx').on(
      t.serviceProviderAssignmentId
    ),
    /** "Per-org per-day photos" H3 hot path. */
    orgCreatedIdx: index('service_provider_photos_org_created_idx').on(t.orgId, t.createdAt),
  })
);

// ============================================================================
// §M. Customer portal (H7 in DB-HARDEN)
// ============================================================================
//
// The customer is a NEW user type — parallel to service_provider
// (§L, H2) and member (§B, H0). They are external users with
// scoped access to THEIR OWN service data (their own bids,
// their own invoices, their own service schedule, their own
// messages with the operator). NOT members of the operator's
// org. See:
//   - DB-HARDEN.md §7 (H7 spec, locked 2026-08-15)
//   - RBAC.md §6 (the customer role section)
//   - TIER-AUDIT.md §1.2-1.5 (the customer auth model +
//     the portalAccessEnabled flag rationale)
//   - CUSTOMER-PORTAL.md Phase 3 (the portal UI, ships in H7c)
//
// Why NOT reuse better-auth's user table:
//   Same reasoning as §L (SPs) — the customer lifecycle is
//   fundamentally different. A better-auth user is a full org
//   member with role-based access to the org's data; a customer
//   is an external user with scoped access to their own service
//   data. Forcing customers through better-auth would mean
//   either (a) creating a fake "viewer" role (gives them
//   org-wide read — too broad), or (b) building a parallel
//   auth system anyway. This section ships the parallel system
//   up front. Migration 0049.
//
// Why a separate audit log (not usageEvents / auditLog /
// service_provider_audit_log):
//   Different actor (customer, not member or SP), different
//   retention (7-year compliance vs 13-month product analytics),
//   different scope (customerId, not orgId). The H3 activity
//   page will JOIN all 4 tables to render the org-wide timeline.
//
// H7a scope (this slice):
//   - customer_portal_sessions: the session store
//   - customer_portal_audit_log: the per-request audit trail
//   - ALTER customers ADD COLUMN portalAccessEnabled (defined
//     inline above in the `customers` table export, not here)
// H7b: /api/customer/magic-link request + verify + password
//      login endpoints + customer_messages table + the
//      org-admin "enable portal access" flow
// H7c: /portal/login UI + /portal/dashboard + /portal/bids +
//      /portal/invoices + /portal/messages (the actual
//      CUSTOMER-PORTAL.md Phase 3 surface)

// ---- §M.1 customer_portal_sessions — the customer session store ----

/**
 * v2 M2+ H7a (2026-08-16) — Customer portal sessions.
 *
 * One row per active customer-portal session. Created by the
 * magic-link verify endpoint (H7b) when the customer clicks
 * the link in their email. Looked up by the `requireCustomer`
 * middleware on every /portal/* request.
 *
 * Separate from better-auth's `session` table (the customer
 * is NOT a better-auth user) and from `service_provider_sessions`
 * (the customer is not an SP). The cookie name is
 * `tidy_customer_session` (vs better-auth's `tidy_session` and
 * SP's `tidy_sp_session`), so the three don't collide. The
 * requireCustomer middleware reads ONLY `tidy_customer_session`.
 *
 * The `token` column is a 32-char base64url string (256 bits).
 * The cookie is a bare token (no signing — the token itself
 * is unguessable). The token + the customer id + the expiry
 * are enough to authenticate.
 *
 * expiresAt: epoch ms. The middleware rejects expired sessions
 * and clears the cookie. Sessions are issued with 30-day idle
 * TTL per TIER-AUDIT §1.2. The middleware updates lastSeenAt
 * on every authenticated request; if the idle window passes,
 * the session is rejected.
 *
 * Migration 0049.
 */
export const customerPortalSessions = sqliteTable(
  'customer_portal_sessions',
  {
    id: text('id').primaryKey(),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    /** The bare 32-char base64url session token. UNIQUE. */
    token: text('token').notNull().unique(),
    /** Epoch ms when the session expires. */
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    /** The request IP at session-create time. */
    ip: text('ip'),
    /** The request UA at session-create time. */
    userAgent: text('user_agent'),
    /** Updated on every authenticated request. */
    lastSeenAt: integer('last_seen_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    /** "Look up the session by token" hot path. */
    tokenIdx: index('customer_portal_sessions_token_idx').on(t.token),
    /**
     * "Revoke all sessions for this customer" hot path on
     * the org-admin "disable portal access" action (H7b) +
     * the future "log out all other sessions" action.
     */
    customerIdx: index('customer_portal_sessions_customer_id_idx').on(
      t.customerId
    ),
  })
);

// ---- §M.2 customer_portal_audit_log — the customer's actions ----

/**
 * v2 M2+ H7a (2026-08-16) — Customer portal audit log.
 *
 * One row per customer-portal action. Initial action set
 * (H7a, this slice):
 *   - 'session_created' — a new session was created
 *   - 'session_revoked' — a session was revoked (logout, org
 *     admin "disable portal access", etc.)
 *   - 'portal_access_disabled' — the org admin set
 *     portalAccessEnabled=0 (H7b)
 *   - 'login_attempt_failed' — wrong/expired token, etc. (H7b)
 *
 * New actions land in H7b + H7c as the customer-portal surface
 * grows (e.g. 'bid_viewed', 'invoice_paid', 'message_sent').
 *
 * The FK to customers.id is RESTRICT (not CASCADE) — the
 * audit log is the compliance record; hard-deletes of a
 * customer must fail (the app must archive/soft-delete first).
 * Matches the service_provider_audit_log FK behavior in §L.
 *
 * Migration 0049.
 */
export const customerPortalAuditLog = sqliteTable(
  'customer_portal_audit_log',
  {
    id: text('id').primaryKey(),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'restrict' }),
    /** Denormalized org_id for fast org-scoped queries. */
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    action: text('action').notNull(),
    /** 'bid' | 'invoice' | 'message' | 'session' | null. */
    targetType: text('target_type'),
    /** Polymorphic FK to the target row; validated at the app layer. */
    targetId: text('target_id'),
    /** JSON: common keys 'ip', 'userAgent', 'reason'. */
    metadata: text('metadata'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    /** "Show me this customer's activity" hot path. */
    customerIdx: index('customer_portal_audit_log_customer_id_idx').on(
      t.customerId
    ),
    /**
     * "Show me all customer activity for this org" hot path on
     * the H3 activity page's "Customer actions" scope filter.
     * Composite with createdAt for the date-range query.
     */
    orgIdx: index('customer_portal_audit_log_org_id_idx').on(
      t.orgId,
      t.createdAt
    ),
    /** "Show me all activity in the last N days" hot path. */
    createdAtIdx: index('customer_portal_audit_log_created_at_idx').on(
      t.createdAt
    ),
  })
);

// ---- §M.3 customer_invites — the magic-link token store ----

/**
 * v2 M2+ H7b (2026-08-16) — Customer magic-link invites.
 *
 * One row per magic-link request. Created by the
 * /api/customer/magic-link/request endpoint when a
 * customer asks for a sign-in link. Looked up by the
 * /api/customer/magic-link/verify endpoint when the
 * customer clicks the link. Deleted on use (single-use,
 * 15-min TTL).
 *
 * The token column has a UNIQUE INDEX so the verify
 * endpoint can look up the invite by token in O(1).
 * 32-char base64url = 256 bits of entropy (per the
 * generateCustomerMagicLinkToken helper in portal-auth.ts).
 *
 * Migration 0050.
 */
export const customerInvites = sqliteTable(
  'customer_invites',
  {
    id: text('id').primaryKey(),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    /** Denormalized org_id for fast org-scoped queries. */
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    /** 32-char base64url token. UNIQUE. */
    token: text('token').notNull().unique(),
    /** Epoch ms when the invite was created. */
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    /** Epoch ms when the invite expires. */
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    /** The request IP at request time. */
    ip: text('ip'),
    /** The request UA at request time. */
    userAgent: text('user_agent'),
    /** NULL until the customer uses the link. */
    consumedAt: integer('consumed_at', { mode: 'timestamp_ms' }),
  },
  (t) => ({
    /** "Find the invite by token" hot path. */
    tokenIdx: index('customer_invites_token_idx').on(t.token),
    /** "Show me all pending invites for this customer" hot path. */
    customerIdx: index('customer_invites_customer_id_idx').on(
      t.customerId
    ),
  })
);

// ---- §M.4 customer_credentials — the password store ----

/**
 * v2 M2+ H7b (2026-08-16) — Customer credentials (password store).
 *
 * One row per customer with a password set. NOT created
 * on the magic-link verify (the customer signs in via
 * magic link with no password row). The H7c password-set
 * UI inserts a row when the customer picks "set a password
 * for faster sign-in".
 *
 * The hash is PBKDF2-SHA256, 100k iterations, the same
 * algorithm service_provider_credentials (§L.2) uses.
 * The encoded string is self-describing
 * (`pbkdf2$100000$<salt-b64url>$<hash-b64url>`) so a
 * future upgrade to argon2id can co-exist.
 *
 * 100k iterations is the Workers runtime ceiling (per the
 * H2b closeout). For the customer threat model (magic-link
 * is the primary sign-in path; password is a convenience),
 * 100k is acceptable.
 *
 * The per-customer lockout is separate from the per-email
 * bucket (the H1a rate-limit). An attacker brute-forcing a
 * known email gets locked at the per-email bucket AND at
 * the per-customer row — defense in depth.
 *
 * Migration 0050.
 */
export const customerCredentials = sqliteTable(
  'customer_credentials',
  {
    /** 1:1 with customers. PK is the customer id. */
    customerId: text('customer_id')
      .primaryKey()
      .references(() => customers.id, { onDelete: 'cascade' }),
    /** The PBKDF2-encoded hash. Full self-describing string. */
    passwordHash: text('password_hash').notNull(),
    /** Epoch ms of the most recent successful password sign-in. */
    lastLoginAt: integer('last_login_at', { mode: 'timestamp_ms' }),
    /** Consecutive failed password sign-ins. Resets on success. */
    failedAttempts: integer('failed_attempts').notNull().default(0),
    /** Epoch ms when the per-customer lockout expires. */
    lockedUntil: integer('locked_until', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  }
);

// ---- §M.5 customer_messages — the customer ↔ operator thread ----

/**
 * v2 M2+ H7c.2a (2026-08-16) — Customer messages.
 *
 * Per DB-HARDEN.md §7.5 (H7c.2 plan, locked 2026-08-16) +
 * CUSTOMER-PORTAL.md Phase 3 §"Scope" (the threaded messages
 * requirement) + RBAC.md §6.3 (the customer data scope):
 *   The customer ↔ operator thread. One row per message.
 *   The H7c.2 v1 design is read-only for the customer (the
 *   operator's outbound comms integration writes 'operator'
 *   rows; 'customer' rows are deferred to a future "customer
 *   can send a message" iteration).
 *
 * Threading:
 *   In v1, thread_id = customerId (one thread per customer).
 *   The column is a string so a future iteration can split
 *   threads per-bid / per-invoice (thread_id = "bid:<id>" or
 *   "invoice:<id>") without a migration. The UI groups by
 *   thread_id; the queries filter by customerId.
 *
 * FK behaviors (locked 2026-08-16):
 *   - customer_id → customers.id RESTRICT. Mirrors
 *     customer_portal_audit_log. Hard-deletes of the customer
 *     must fail (the app must soft-delete first).
 *   - org_id → organizations.id CASCADE. Denormalized for
 *     fast org-scoped queries (the operator's outbound view
 *     is the source of these). Mirrors customer_portal_sessions.
 *   - operator_user_id → user.id SET NULL. Best-effort
 *     attribution; if the operator leaves, the message stays
 *     (the UI shows "Sent by a former team member").
 *
 * Why a separate table (not a column on customer_portal_audit_log):
 *   The audit log is sparse (1 row per action) and not
 *   customer-facing. Messages are a different shape:
 *   persistent + bidirectional + body text + threaded +
 *   read tracking. Two tables, two retention rules.
 *
 * Indexes (3):
 *   - (customer_id): the /portal/messages "show me my
 *     thread" hot path
 *   - (org_id, sent_at): the operator's outbound comms
 *     view (future integration)
 *   - (thread_id, sent_at): the per-thread ordered read
 *     (also future per-bid / per-invoice thread splits)
 *
 * Migration 0051.
 */
export const customerMessages = sqliteTable(
  'customer_messages',
  {
    id: text('id').primaryKey(),
    /** FK to customers.id. RESTRICT — see migration 0051. */
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'restrict' }),
    /** Denormalized org_id. CASCADE — see migration 0051. */
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    /**
     * The thread grouping key. In H7c.2 v1, this is the
     * customer's id (one thread per customer). Future
     * iterations can use "bid:<id>" or "invoice:<id>" to
     * split threads per-bid / per-invoice.
     */
    threadId: text('thread_id').notNull(),
    /** 'customer' | 'operator'. CHECK constraint at DB layer. */
    sentBy: text('sent_by', { enum: ['customer', 'operator'] }).notNull(),
    /**
     * The operator's user.id when sentBy='operator'. NULL
     * for sentBy='customer'. SET NULL on user delete.
     */
    operatorUserId: text('operator_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    /** The message body. NOT capped at the schema layer; the
     *  route handler validates the length (4000 chars in
     *  H7c.2b). The page renders via escapeHtml (XSS-safe). */
    body: text('body').notNull(),
    /** Epoch ms when the message was sent. */
    sentAt: integer('sent_at', { mode: 'timestamp_ms' }).notNull(),
    /** Epoch ms when the recipient first read the message.
     *  NULL = unread. Set by the page load (H7c.2c) or the
     *  operator's outbound view (future). */
    readAt: integer('read_at', { mode: 'timestamp_ms' }),
    /** Redundant with sentAt today; kept for parity + future. */
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    /** "Show me this customer's thread" hot path. */
    customerIdx: index('customer_messages_customer_id_idx').on(t.customerId),
    /** "Show me all messages for this org" hot path
     *  (operator's outbound view, future). */
    orgIdx: index('customer_messages_org_id_idx').on(t.orgId, t.sentAt),
    /** "Show me this thread" hot path (per-thread ordered
     *  read for /portal/messages + future per-bid / per-invoice
     *  thread views). */
    threadIdx: index('customer_messages_thread_id_idx').on(
      t.threadId,
      t.sentAt
    ),
  })
);

// -----------------------------------------------------------------------------
// v2 M2+ H1.1 v4 (2026-08-17) — SAML Identity Provider handle on
// org_sso_idp. The H1.1 v1 code created a CF Access SAML app
// with the IdP config inline; the 2026 CF API silently dropped
// that shape. v4 splits the IdP into a separate resource
// (`/access/identity_providers`) and stores the IdP handle here
// for cleanup + update.
//
// Per DB-HARDEN.md §8.3.1 (H1.1 spec — CF Access SAML SSO for org
// members) + the v1 code review (2026-08-17 22:45 EDT).
// -----------------------------------------------------------------------------
export const orgSsoConfig = sqliteTable(
  'org_sso_config',
  {
    orgId: text('org_id').primaryKey(),
    ssoEnabled: integer('sso_enabled', { mode: 'boolean' })
      .notNull()
      .default(false),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
  }
);

export const orgSsoIdp = sqliteTable(
  'org_sso_idp',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    idpPriority: integer('idp_priority').notNull().default(0),
    // H1.1 v4: the CF Access Identity Provider handle. Nullable
    // because v1 / v2 / v3 rows were created without it (the
    // inline `saml_config` was silently dropped by the 2026 CF
    // API). v4 code creates the IdP as a separate resource and
    // stores the handle here for cleanup + update.
    cfAccessIdpId: text('cf_access_idp_id'),
    cfAccessAppId: text('cf_access_app_id'),
    cfAccessAud: text('cf_access_aud').notNull(),
    idpEntityId: text('idp_entity_id'),
    idpSsoUrl: text('idp_sso_url'),
    idpCertificate: text('idp_certificate'),
    idpMetadataXml: text('idp_metadata_xml'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => ({
    orgPriorityIdx: index('org_sso_idp_org_priority_idx').on(
      t.orgId,
      t.idpPriority
    ),
    audIdx: index('org_sso_idp_aud_idx').on(t.cfAccessAud),
    orgIdIdx: index('org_sso_idp_org_id_idx').on(t.orgId),
  })
);

// -----------------------------------------------------------------------------
// v2 M2+ H8.1 (2026-08-17) — outbound_emails for the email preview page.
//
// Per DB-HARDEN.md §7.3 (H8.1 sub-slice spec — Core data model + API):
//   The H8 email preview page intercepts every operator-actionable
//   email send. The flow: the route creates an `outbound_emails` row
//   with status='draft', then 302s the operator to the preview page.
//   The preview page shows the recipient, subject, body, and the
//   dynamic variables. The operator can edit, then send/cancel/
//   save-draft. The send endpoint transitions the row to status='sent'
//   + writes the resend_message_id.
//
// Why a separate table (not just columns on email_log):
//   - email_log is the human-readable history (per-org chronological,
//     surfaced in the Outbound view). It's append-only.
//   - outbound_emails is the pre-send composition (the draft + the
//     variable snapshot). It's lifecycle-aware (draft → sent/cancelled/
//     failed) + mutable (the operator can edit the draft before
//     sending).
//   - Two tables, two retention rules. email_log keeps a record of
//     what was sent; outbound_emails keeps a record of what was
//     composed (including the drafts that never went out).
//
// Why the variables are stored as JSON text (not individual columns):
//   Each email template has its own variable shape (bidSent has
//   bidTitle + shareUrl + totalCents, bidFollowup has bidTitle +
//   dayBucket, etc.). The H8.1 spec captures this as a JSON
//   snapshot of the dynamic fields. The preview page re-substitutes
//   the variables in the body for the operator to review. The
//   full template rendering is done in the Worker (in JS, via the
//   email-templates.ts functions) — the table stores the rendered
//   html/text + the variable snapshot for the audit trail.
//
// CHECK constraint on status: enforced at the SQL layer via the
// migration (SQLite CHECK). The Drizzle enum also enforces it at
// the type level.
//
// Migration 0062.
// -----------------------------------------------------------------------------
export const outboundEmails = sqliteTable(
  'outbound_emails',
  {
    id: text('id').primaryKey(),
    /** FK to organizations.id. CASCADE — see migration 0062. */
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    /**
     * The composing operator. RESTRICT — see migration 0062.
     * The operator who composed the email cannot be hard-deleted
     * while they have outbound_emails rows. Soft-delete the user
     * first (the H1 sessions / H2 SP pattern).
     */
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    /**
     * The template name (e.g. 'bidSent', 'bidFollowup',
     * 'invoiceReminder'). Used to re-render the body in the preview
     * page (the email-templates.ts functions look up by name).
     */
    template: text('template').notNull(),
    /**
     * The dynamic fields substituted into the template. JSON text.
     * The preview page shows the variables as a read-only block so
     * the operator can confirm the values look right.
     */
    variables: text('variables').notNull(),
    /** The recipient email (rendered in the To: field). */
    toAddress: text('to_address').notNull(),
    /** The sender email (rendered in the From: field). */
    fromAddress: text('from_address').notNull(),
    /** The email subject (the operator can edit in the preview). */
    subject: text('subject').notNull(),
    /** The rendered HTML body. */
    bodyHtml: text('body_html').notNull(),
    /** The rendered plain-text body (the Resend/email provider prefers both). */
    bodyText: text('body_text').notNull(),
    /**
     * The operator's optional personal note, prepended to the body
     * on send. NULL by default. Set via the preview page's
     * "Add a personal note" textarea.
     */
    personalNote: text('personal_note'),
    /**
     * 'draft' | 'sent' | 'cancelled' | 'failed'. CHECK constraint
     * at the SQL layer. The compose endpoint sets 'draft'; the
     * send endpoint transitions to 'sent' or 'failed'; the
     * cancel endpoint transitions to 'cancelled'.
     */
    status: text('status', {
      enum: ['draft', 'sent', 'cancelled', 'failed'],
    })
      .notNull()
      .default('draft'),
    /** Epoch ms when the email was successfully sent. NULL until then. */
    sentAt: integer('sent_at', { mode: 'timestamp_ms' }),
    /**
     * The Resend / Cloudflare Email error message when status='failed'.
     * NULL otherwise.
     */
    failureReason: text('failure_reason'),
    /**
     * The Resend / Cloudflare Email message ID after a successful
     * send. NULL until then. Used for delivery status webhooks.
     */
    resendMessageId: text('resend_message_id'),
    /**
     * v2 M2+ H8.3.x polish (2026-08-17) — free-form JSON
     * metadata set at compose-time + read at send-time. The
     * shape is documented in DB-HARDEN.md §7.10. The two
     * use cases are:
     *   - `metadata.__postSend`: the post-send hook spec
     *     (e.g., `{ type: 'flipBidStatus', bidId }`). The
     *     preview page's send handler reads this AFTER
     *     `sendOutbound()` succeeds + fires the hook.
     *   - `metadata.bcc`: the BCC recipients (per-operator
     *     forwarding email). The `sendOutbound()` helper
     *     reads this + includes it in the trySendEmail call.
     * NULL = no metadata. The H8.3 v1 call sites don't set
     * this; the H8.3.x polish (lost-bids + bid-send
     * post-send) does.
     */
    metadata: text('metadata'),
    /** Standard audit timestamps. */
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => ({
    /** "Show me this org's drafts" hot path. */
    orgUserIdx: index('outbound_emails_org_user_idx').on(t.orgId, t.userId),
    /** "Show me all drafts" filter. */
    statusIdx: index('outbound_emails_status_idx').on(t.status),
    /** "Newest first" sort for the outbound history page. */
    createdAtIdx: index('outbound_emails_created_at_idx').on(t.createdAt),
  })
);

/**
 * M3.5 (M3.5-FIELD-OPS.md §3.1) — job_photos table.
 *
 * One row per photo captured at a job site. Crew takes the photo
 * on /app/crew/today (camera on mobile, library picker on desktop),
 * uploads to R2 (`tidy-job-photos` bucket, lifecycle 7 years), and
 * the row is attached to the schedule_entries row that the crew
 * is working on. The dispatch board shows a photo-count badge per
 * job; the customer portal surfaces the photos on the job detail.
 *
 * Field semantics:
 *   - kind: 'before' | 'after' | 'other'. Per-org toggle
 *     (org.features.photos_required_kinds) decides which kinds are
 *     required when org.features.photos_required = true. 'other'
 *     is for damage documentation, etc.
 *   - r2_key: under `tidy-job-photos/{orgId}/{entryId}/{photoId}.jpg`.
 *     The 7-year retention is enforced by an R2 bucket policy + a
 *     D1 cron that NULLs the r2_key after expiry (keeps the audit
 *     trail without the binary).
 *   - lat/lng: captured GPS (nullable; desktop uploads + denied
 *     permission on mobile don't have GPS).
 *   - captured_at: when the photo was taken on the device.
 *   - captured_by_user_id: the crew member who took the photo.
 *     SET NULL on user delete (don't cascade-delete the photo).
 *
 * Indexes:
 *   - (org_id, schedule_entry_id): the dispatch board's
 *     "show me all photos for this job" hot path.
 *   - (org_id, captured_at): the retention cron that expires
 *     photos older than 7 years.
 *
 * See migration 0073.
 */
export const jobPhotos = sqliteTable(
  'job_photos',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id').notNull(),
    scheduleEntryId: text('schedule_entry_id')
      .notNull()
      .references(() => scheduleEntries.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['before', 'after', 'other'] }).notNull(),
    r2Key: text('r2_key').notNull(),
    lat: real('lat'),
    lng: real('lng'),
    capturedAt: integer('captured_at').notNull(),
    capturedByUserId: text('captured_by_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    // v2 M3.5 Task #6 (2026-08-20) — upload lifecycle status.
    // 'pending' = server wrote the row but R2 PUT hasn't confirmed.
    // 'uploaded' = client PUT'd the file + committed via /commit.
    // 'failed' = client PUT failed + committed failed (gray badge).
    // Default 'uploaded' so legacy rows from pre-0078 migrations
    // stay in the "complete" state. See migration 0078.
    //
    // v0.10.25 (M3.5 §1.4 follow-up, 2026-08-21) — 'expired' =
    // the 7-year retention cron (cron.ts::processJobPhotoRetention)
    // deleted the R2 binary + flipped the status. The row stays as
    // an audit trail reference (which job + when + by whom), but
    // the bytes are gone. The status enum widens without a
    // migration: prod D1's `job_photos.status` column has no CHECK
    // constraint (verified 2026-08-21 — the migration file
    // `0078_job_photos_status.sql` adds the column + the composite
    // index but no CHECK), so the wider TS enum is authoritative.
    status: text('status', { enum: ['pending', 'uploaded', 'failed', 'expired'] })
      .notNull()
      .default('uploaded'),
  },
  (t) => ({
    orgEntryIdx: index('idx_job_photos_org_entry').on(t.orgId, t.scheduleEntryId),
    capturedAtIdx: index('idx_job_photos_captured_at').on(t.orgId, t.capturedAt),
    // M3.5 §6 Task #6 — composite index for the dispatch board's
    // "show me the photo count for this job" hot path. The status
    // is included so a query like WHERE schedule_entry_id = ?
    // AND status = 'uploaded' can use the index.
    orgEntryStatusIdx: index('idx_job_photos_org_entry_status').on(
      t.orgId,
      t.scheduleEntryId,
      t.status
    ),
  })
);

/**
 * M3.5 (M3.5-FIELD-OPS.md §3.5) — route_optimizations audit trail.
 *
 * Every "Optimize" click on the dispatch board generates a row.
 * The before/after order arrays + per-leg totals let the office
 * (and future BI) answer "did the optimization actually save
 * time?"
 *
 * The optimizer (greedy nearest-neighbor + 2-opt local search)
 * runs in <1ms per crew-day at our scale (≤20 stops/crew/day).
 * 3 opt modes (per M3.5-FIELD-OPS.md §1.6, locked 2026-08-19):
 *   - distance: Haversine-only, fastest compute.
 *   - time:     Haversine + per-leg avg-speed; the default per
 *               author direction "tightest."
 *   - duration: factor in job duration to minimize total day.
 *
 * Field semantics:
 *   - for_date: 'YYYY-MM-DD' in the org's timezone.
 *   - before_order / after_order: JSON arrays of schedule_entry_ids.
 *   - before_total_seconds / after_total_seconds: the unit
 *     matches opt_mode (seconds of drive time for 'time'/'duration';
 *     meters for 'distance' is converted to seconds by the route
 *     layer so the unit is consistent in the audit trail).
 *
 * See migration 0074.
 */
export const routeOptimizations = sqliteTable(
  'route_optimizations',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id').notNull(),
    crewId: text('crew_id')
      .notNull()
      .references(() => crews.id, { onDelete: 'cascade' }),
    forDate: text('for_date').notNull(),
    optMode: text('opt_mode', {
      enum: ['distance', 'time', 'duration'],
    }).notNull(),
    beforeOrder: text('before_order').notNull(),
    afterOrder: text('after_order').notNull(),
    beforeTotalSeconds: integer('before_total_seconds').notNull(),
    afterTotalSeconds: integer('after_total_seconds').notNull(),
    appliedAt: integer('applied_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    appliedByUserId: text('applied_by_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    // M3.5 §12.4 polish (2026-08-20) — multi-day opt tracks the
    // window size. rangeDays=1 = single-day (the legacy path);
    // rangeDays>1 = multi-day (the new /optimize/range endpoint).
    // The revert endpoint queries WHERE rangeDays = N for the
    // matching crew+fromDate to find the audit row.
    rangeDays: integer('range_days').notNull().default(1),
  },
  (t) => ({
    orgCrewDateIdx: index('idx_route_optimizations_org_crew_date').on(
      t.orgId,
      t.crewId,
      t.forDate
    ),
    orgCrewRangeIdx: index('idx_route_optimizations_org_crew_range').on(
      t.orgId,
      t.crewId,
      t.forDate,
      t.rangeDays
    ),
  })
);
