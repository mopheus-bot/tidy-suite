-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0049: Customer Portal (CP) — sessions + audit log + portalAccessEnabled
--                  v2 M2+ H7a (Customer Role + Portal Auth, foundation slice, 2026-08-16)
--
-- Per DB-HARDEN.md §7 (H7 spec, locked 2026-08-15) + RBAC.md §6 (the
-- customer role section) + TIER-AUDIT.md §1.2-1.5 (the customer
-- auth model) + CUSTOMER-PORTAL.md Phase 3 (the portal UI):
--   The customer is a NEW user type — parallel to service_provider
--   (H2) and member (H0). They have:
--     - separate lifecycle (invited -> active -> portalAccessEnabled=false)
--     - separate auth context (magic link first; password optional in H7b)
--     - separate session store (tidy_customer_session cookie, separate
--       from tidy_session for members + tidy_sp_session for SPs)
--     - separate audit log (7-year retention for compliance, same
--       as the SP audit log)
--     - scoped data access (their own customerId — every query
--       scopes to customerId, not orgId)
--
-- Why NOT reuse better-auth's user table:
--   The customer lifecycle is fundamentally different. A
--   better-auth user is a full org member with role-based access
--   to the org's data; a customer is an external user with
--   scoped access to THEIR OWN service data (their own bids,
--   their own invoices, their own service schedule). Forcing
--   customers through better-auth would mean either (a) creating
--   a fake "viewer" role for them (gives them org-wide read
--   access — way too broad), or (b) building a parallel auth
--   system anyway (more work, more risk). This migration ships
--   the parallel system up front — same architecture decision
--   we made for service_providers in 0048.
--
-- Why a separate audit log (not usageEvents or auditLog):
--   usageEvents has 13-month retention for product analytics.
--   auditLog is sparse (1 writer in crew.ts) and product-internal.
--   Customer actions need 7-year retention for compliance
--   (regulators + insurance audits + GDPR "right to access"
--   timelines). Different retention = different table. The
--   H3 page (H3 in DB-HARDEN) will JOIN this table with
--   usageEvents + auditLog + service_provider_audit_log to
--   render the org-wide activity timeline.
--
-- Why magic link first (not password like SPs):
--   The customer might log in from a different device (their
--   phone, the operator's tablet at a meeting). Magic link
--   works without remembering a password. Per RBAC §6.3 + §6.6,
--   the customer uses magic link first; password is added in
--   H7b (per-customer "set a password for faster sign-in" UI,
--   gated behind the magic-link-first default).
--
-- Why 30-day idle TTL (per TIER-AUDIT §1.2):
--   The customer is a "casual" user — they sign in to check on
--   their service, sign a bid, or pay an invoice. They don't
--   sign in daily. 30 days idle is friendlier than the 14-day
--   better-auth default or the 7-day SP default. The magic-link
--   token itself is 15 min (matches better-auth's email
--   verification TTL).
--
-- Why portalAccessEnabled on customers (vs a separate table):
--   Per TIER-AUDIT §1.5, the customer exists in the `customers`
--   table already (they're the org's customer record, used for
--   bids/invoicing/etc.). The portal-access flag is a 1-bit
--   attribute of that existing record — it doesn't need its
--   own table. The flag is set by the org admin (or by the
--   H7b invite flow) and checked by the `requireCustomer`
--   middleware. If the org admin disables portal access, the
--   existing sessions are revoked (H7b) and the customer can't
--   sign in again until re-enabled.
--
-- Why a tier gate lives at the org-admin layer, NOT in the
-- middleware:
--   Per the H7a spec (DB-HARDEN §7.1, locked 2026-08-16): the
--   requireCustomer middleware checks ONLY the portalAccessEnabled
--   flag. The tier gate ("customer portal is Corporate-only
--   initially; Business+ after TIER-AUDIT §3.4 fix") lives in
--   the H7b org-admin invite flow — when the admin tries to
--   set portalAccessEnabled=true, the route checks the org's
--   tier. The middleware stays simple + tier-agnostic, so the
--   §3.4 fix doesn't require a middleware update.
--
-- H7a scope (this slice):
--   - 2 new tables: customer_portal_sessions, customer_portal_audit_log
--   - 1 ALTER on customers: ADD COLUMN portalAccessEnabled
--   - Drizzle schema: §M in src/db/schema.ts (parallel to §L for SPs)
--   - No API routes, no UI pages — those land in H7b + H7c
--   - portal-auth.ts (issueCustomerMagicLink, validateCustomerSession,
--     revoke*, cookie helpers)
--   - auth-customer-middleware.ts (requireCustomer)
--   - /api/customer/me smoke-test endpoint (mounted in src/index.ts)
--
-- H7a tests (~17 new, total 1289 -> 1306):
--   - 5 schema-read on the 2 new tables + the new customers column
--   - 5 source-read on this migration (one per table shape + the
--     ALTER + 1 file-listing)
--   - 1 cross-source (Drizzle schema ↔ migration agree on FK +
--     column shape — the subtle bug-prevention that bit H1/H2)
--   - 3 route smoke (/api/customer/me 401/401/200)
--   - 3 source-read on portal-auth.ts (cookie helpers, session
--     lookup, revoke)
--
-- H7a live-verify at scripts/verify-h7a-customer-foundation.cjs:
--   Local D1: apply migration 0049, assert 2 new tables + the
--   new customers.portalAccessEnabled column + all indexes + a
--   sample INSERT/SELECT round-trip on customer_portal_sessions.
--   tidyhq.app: full flow — reset test customer via D1 → INSERT
--   magic token → call /api/customer/me → assert 200 + profile
--   → revoke → assert 401. Self-healing per the H1f pattern.
--
-- H7b / H7c deferred (not in this slice):
--   H7b: /api/customer/magic-link request + verify endpoints +
--         /api/customer/login (password) + customer_messages table
--         + the org-admin invite flow + the spInvite-style
--         customerInvite email template
--   H7c: /portal/login UI + /portal/dashboard + /portal/bids +
--         /portal/invoices + /portal/messages (the actual
--         CUSTOMER-PORTAL.md Phase 3 surface)

-- ----------------------------------------------------------------------------
-- 1. ALTER customers — add portalAccessEnabled
-- ----------------------------------------------------------------------------
--
-- One bit on the existing customers row. The customer record
-- itself already exists (orgs create customers via
-- /app/customers/new for invoicing etc.). The portal-access
-- flag is independent of the rest of the customer record —
-- a customer can exist for years without portal access, then
-- the org admin enables it (H7b) and the customer gets a
-- magic link to set up their portal sign-in.
--
-- 0 (default) = portal access disabled. The customer exists
--              in the org's CRM but cannot sign in to the
--              portal. The requireCustomer middleware
--              rejects with 403.
-- 1           = portal access enabled. The customer can
--              sign in via magic link (H7b) and access
--              /portal/dashboard.
--
-- The org-admin "enable portal access" action (H7b) is the
-- tier gate. Setting portalAccessEnabled=1 on a customer in
-- a non-Corporate org returns 402 (or whatever H7b picks).
-- This migration is tier-agnostic on purpose; the tier gate
-- lives in the route handler, not the column default.
ALTER TABLE customers ADD COLUMN portal_access_enabled INTEGER NOT NULL DEFAULT 0;

-- ----------------------------------------------------------------------------
-- 2. customer_portal_sessions — the session store
-- ----------------------------------------------------------------------------
--
-- The customer's auth session. The magic-link verify endpoint
-- (H7b) creates a row here when the customer clicks the link
-- in their email; subsequent /portal/* requests (H7c) look it
-- up by the session token (which is in the tidy_customer_session
-- cookie).
--
-- Separate from better-auth's `session` table (the customer
-- is NOT a better-auth user) and from service_provider_sessions
-- (the customer is not an SP). The cookie name is
-- `tidy_customer_session` (vs better-auth's `tidy_session` and
-- SP's `tidy_sp_session`), so the three don't collide in the
-- browser. The `requireCustomer` middleware reads ONLY
-- `tidy_customer_session`; `requireAuth` reads ONLY
-- `tidy_session`; `requireServiceProvider` reads ONLY
-- `tidy_sp_session`. A browser with multiple cookies (impossible
-- in practice — you can only be one of the three at a time,
-- since the user types live in different tables) has its
-- access scoped to whichever middleware ran first.
--
-- The token column is a 32-char base64url string (256 bits).
-- It's the part of the cookie that's looked up on every
-- request; the cookie is a bare token (no signing — the
-- token itself is unguessable). The token + the customer id
-- + the expiry are enough to authenticate.
--
-- expires_at: epoch ms. The middleware rejects expired
-- sessions and clears the cookie. Sessions are issued with
-- 30-day idle TTL per TIER-AUDIT §1.2. The middleware
-- updates last_seen_at on every authenticated request; if
-- the idle window passes (now - last_seen_at > 30 days),
-- the session is rejected.
--
-- ip + user_agent: the request IP and UA at magic-link
-- verify time. The /portal/settings/sessions page (H7c, if
-- we add one) would render this; for H7a we just store it
-- for the audit log.
--
-- last_seen_at: updated on every authenticated request
-- (cheap — the middleware does a single UPDATE on every
-- /portal/* call). Used for the 30-day idle TTL check.
CREATE TABLE IF NOT EXISTS customer_portal_sessions (
  id TEXT PRIMARY KEY,
  -- FK to customers.id. CASCADE on delete: if the customer
  -- record is hard-deleted (rare; we usually soft-delete
  -- via status='archived' if we add that later), the session
  -- goes with them. The org admin's "disable portal access"
  -- action (H7b) does NOT delete the customer; it sets
  -- portalAccessEnabled=0 and revokes sessions via
  -- `DELETE FROM customer_portal_sessions WHERE customer_id = ?`.
  customer_id TEXT NOT NULL
    REFERENCES customers(id) ON DELETE CASCADE,
  -- The bare 32-char base64url session token. UNIQUE so the
  -- middleware can look up the session by token in O(1).
  token TEXT NOT NULL UNIQUE,
  -- Epoch ms when the session expires. The middleware
  -- rejects expired sessions.
  expires_at INTEGER NOT NULL,
  -- The request IP at session-create time. Stored for the
  -- audit log + the future /portal/settings/sessions page.
  ip TEXT,
  -- The request UA at session-create time. Same as SPs —
  -- parsed by the same UA parser the H1e sessions page uses.
  user_agent TEXT,
  -- Updated on every authenticated request. NULL until the
  -- first request after session create.
  last_seen_at INTEGER,
  created_at INTEGER NOT NULL
);

-- The middleware hot path: "look up the session by token".
-- The UNIQUE on token already creates an index; this
-- declaration makes the intent explicit.
CREATE INDEX IF NOT EXISTS customer_portal_sessions_token_idx
  ON customer_portal_sessions(token);

-- The "revoke all sessions for this customer" hot path on
-- the org-admin "disable portal access" action (H7b) +
-- the "log out all other sessions" future action.
CREATE INDEX IF NOT EXISTS customer_portal_sessions_customer_id_idx
  ON customer_portal_sessions(customer_id);

-- ----------------------------------------------------------------------------
-- 3. customer_portal_audit_log — the customer's actions
-- ----------------------------------------------------------------------------
--
-- Separate from usageEvents (different retention) and from
-- auditLog (which is sparse, 1 writer, and product-internal)
-- and from service_provider_audit_log (different actor). Every
-- customer action writes a row here. The H3 page (H3 in
-- DB-HARDEN) reads this table to render the customer slice of
-- the org-wide activity timeline.
--
-- action: a stable enum. Initial set (H7a, this migration):
--   'session_created'   — a new session was created (magic-link
--                          verify or future password sign-in)
--   'session_revoked'   — a session was revoked (logout, org
--                          admin "disable portal access", etc.)
--   'portal_access_disabled' — the org admin set
--                          portalAccessEnabled=0 (H7b)
--   'login_attempt_failed' — wrong/expired token, wrong
--                          password, etc. (H7b)
-- New actions are added as new customer-portal features ship
-- in H7b + H7c (e.g. 'bid_viewed', 'invoice_paid',
-- 'message_sent').
--
-- target_type + target_id: the (table, pk) the action affected.
-- Nullable for global actions (session_created, session_revoked,
-- portal_access_disabled). The route handler sets these for
-- per-record actions.
--
-- metadata: JSON. Common keys: 'ip' (the request IP), 'userAgent'
-- (the request UA), 'reason' (e.g. for session_revoked: 'logout'
-- | 'disabled' | 'expired').
--
-- The org_id is DENORMALIZED for fast org-scoped queries
-- ("show me all customer activity for my org this week").
-- Without this, the org-scoped query would JOIN through
-- customers (or denormalize at query time, which loses the
-- index). The denormalized org_id is updated atomically
-- with the customer's other fields — see the
-- writeCustomerPortalAuditLog helper (H7a).
--
-- FK to customers.id is RESTRICT (not CASCADE): the audit
-- log is the compliance record, hard-deletes of the customer
-- must fail (the app must archive/soft-delete first). This
-- matches the service_provider_audit_log FK behavior (0048).
CREATE TABLE IF NOT EXISTS customer_portal_audit_log (
  id TEXT PRIMARY KEY,
  -- FK to customers.id. NOT CASCADE — we keep the audit log
  -- even when the customer is hard-deleted (rare; the audit
  -- log is the compliance record). The H7b disable-portal-access
  -- action sets portalAccessEnabled=0 but does NOT delete the
  -- customer row, so the FK still resolves.
  customer_id TEXT NOT NULL
    REFERENCES customers(id) ON DELETE RESTRICT,
  -- Denormalized org_id for fast org-scoped queries (the H3
  -- activity page's "Customer actions" scope filter). Mirrors
  -- the customer's org_id at the time the row is written.
  org_id TEXT NOT NULL
    REFERENCES organizations(id) ON DELETE CASCADE,
  -- See the enum above. New values are added in H7b + H7c
  -- as the customer-portal feature surface grows.
  action TEXT NOT NULL,
  -- 'bid' | 'invoice' | 'message' | 'session' | null.
  -- Nullable for global actions (session_created,
  -- portal_access_disabled). The route handler sets this
  -- for per-record actions.
  target_type TEXT,
  -- FK to the target row, polymorphic like SP. NOT a DB-level
  -- FK; validated at the app layer.
  target_id TEXT,
  -- JSON. Common keys: 'ip', 'userAgent', 'reason'. Stored as
  -- TEXT (not JSONB — D1 SQLite doesn't have JSONB); the
  -- app layer parses with JSON.parse.
  metadata TEXT,
  created_at INTEGER NOT NULL
);

-- The "show me this customer's activity" hot path on the
-- customer detail popup (org admin view, H7c).
CREATE INDEX IF NOT EXISTS customer_portal_audit_log_customer_id_idx
  ON customer_portal_audit_log(customer_id);

-- The "show me all customer activity for this org" hot path
-- on the H3 activity page's "Customer actions" scope filter.
-- Composite with created_at for the date-range query.
CREATE INDEX IF NOT EXISTS customer_portal_audit_log_org_id_idx
  ON customer_portal_audit_log(org_id, created_at);

-- The "show me all activity in the last N days" hot path
-- (for the activity page's default 7d filter).
CREATE INDEX IF NOT EXISTS customer_portal_audit_log_created_at_idx
  ON customer_portal_audit_log(created_at);
