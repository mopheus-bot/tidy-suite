-- Migration 0069: free_tier_override column on organizations
--                  (v3 propagation 2026-08-18, per PRICING-DECISION-LOG.md)
--
-- Per PRICING-DECISION-LOG.md "What's in the propagation" (v3 entry,
-- 2026-08-18): the v3 pricing revision adds a `free_tier_override`
-- column on `organizations` for internal TidySuite team accounts
-- (Morgan's `operator@example.com` org → lifetime Corporate, a collaborator's
-- `billing@example.com` org → lifetime Business). The
-- override is the "lifetime tier" — when set, the org gets the
-- override tier's features with no billing.
--
-- Design rationale:
--   - Nullable: NULL means "no override, use the natural `tier`."
--     This is the default for all non-internal accounts. The
--     column is opt-in for the TidySuite team only.
--   - The `effectiveTier()` helper in `app/src/lib/auth-middleware.ts`
--     reads this column and returns the override if set, else the
--     natural `tier`. The billing code (Stripe subscription
--     logic) treats the override as "no subscription required."
--   - The 2FA gate (`requireMfaComplete`) checks the NATURAL
--     `tier`, NOT the effective tier. So an override of
--     'corporate' on a business-tier org does NOT force MFA —
--     only setting the natural `tier` to 'corporate' does.
--     This is intentional: the override is for feature access,
--     not for security policy application.
--   - CHECK constraint matches the `tier` enum to keep the
--     values consistent. A future migration can add a new tier
--     to both columns simultaneously.
--   - Partial index speeds up the "find all orgs with an override"
--     query (currently used only by ops; future billing code may
--     use it to skip Stripe subscription creation).
--
-- The 2 row updates (Morgan + a collaborator) are documented in
-- `docs/MARKETING-REFRESH-REDO-2026-08-18.md` §1.3 + §3 Step 1
-- + §4. The user signed off on 2026-08-18 15:24 EDT.
--
-- No other tables need to change. The `members` table is unaffected
-- (memberships are still per-user per-org, regardless of override).
-- The `usage_events` table is unaffected (the override is a feature
-- gate, not a quota change). The Stripe webhook handler is
-- unaffected (overridden orgs have no Stripe subscription).
--
-- Why hand-written (not `pnpm db:generate`):
--   Same reason as migration 0047 (two_factor) + 0058/0059
--   (org_id triggers): deeply commented, rationale-first, keeps
--   the layout consistent with the surrounding migrations. The
--   Drizzle schema in `src/db/schema.ts` declares the column
--   forward-compatibly; a re-run of `pnpm db:generate` would
--   produce a near-identical migration.

ALTER TABLE organizations ADD COLUMN free_tier_override TEXT
  CHECK (free_tier_override IN ('free', 'solo', 'pro', 'business', 'corporate'));

-- Partial index: speeds up the "find all overridden orgs" query
-- (used by ops + future billing code). The WHERE clause keeps the
-- index small — most orgs have NULL.
CREATE INDEX IF NOT EXISTS idx_organizations_free_tier_override
  ON organizations(free_tier_override)
  WHERE free_tier_override IS NOT NULL;
