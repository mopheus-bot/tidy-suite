-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0050: Customer auth — invites + credentials
--                  v2 M2+ H7b (Customer Auth Flow, 2026-08-16)
--
-- Per DB-HARDEN.md §7.2 (H7b plan, locked 2026-08-16) +
-- RBAC.md §6 + TIER-AUDIT.md §1.2-1.5 + CUSTOMER-PORTAL.md
-- Phase 3 (the portal UI, ships in H7c):
--   The H7a slice (0049) laid the foundation: 2 tables
--   (customer_portal_sessions, customer_portal_audit_log) +
--   the customers.portalAccessEnabled ALTER. H7a shipped
--   the requireCustomer middleware + the /api/customer/me
--   smoke-test route, but the customer-facing auth flow
--   (magic-link request/verify, password sign-in, logout)
--   needs 2 more tables to work.
--
-- H7b adds:
--   1. customer_invites — the magic-link token store. The
--      /api/customer/magic-link/request endpoint inserts a
--      row here when a customer asks for a sign-in link;
--      the /api/customer/magic-link/verify endpoint
--      reads + deletes it (single-use, 15-min TTL).
--
--   2. customer_credentials — the password store. The
--      /api/customer/login endpoint reads this for
--      password verification. PBKDF2-SHA256-100k, same
--      algorithm as service_provider_credentials (0048) +
--      same per-customer brute-force lockout (5 failed
--      attempts → 15-min lock).
--
-- Why a separate invite table (not a column on
-- customer_portal_sessions):
--   A magic-link token is NOT a session — it's a single-use
--   credential that creates a session on use. The token
--   lives 15 minutes; the session lives 30 days. Conflating
--   them in one table would require a "is_used" + "expires_at"
--   + "token" + "session_token" set of columns, and the
--   lookup hot path for the verify endpoint (UNIQUE on token)
--   would conflict with the lookup hot path for the middleware
--   (also UNIQUE on token). Two tables, two distinct lookup
--   shapes, both indexed in O(1).
--
-- Why customer_credentials is 1:1 (not 1:many):
--   A customer has at most one password, ever. If they want
--   to change it, we UPDATE the row (we don't insert a new
--   one — the old hash is gone). The PK is the customer_id,
--   NOT a synthetic id. This mirrors service_provider_credentials
--   (0048).
--
-- Why FK behaviors:
--   - customer_invites.customer_id -> customers.id CASCADE:
--     when the customer is hard-deleted, the invite goes too.
--     The org admin's "disable portal access" action
--     (H7c) does NOT delete the customer; it sets
--     portalAccessEnabled=0 and explicitly DELETEs any
--     pending invites via DELETE FROM customer_invites.
--   - customer_credentials.customer_id -> customers.id
--     CASCADE: when the customer is hard-deleted, the
--     password row goes too. The customer record is
--     unusable without the password.
--
-- Why no portalAccessEnabled check at the DB level:
--   The portalAccessEnabled flag is on the customers table
--   (ALTER'd in 0049). The customer_invites and
--   customer_credentials tables don't need a denormalized
--   copy — every read joins to customers and checks the
--   flag in the same query. This keeps the source of
--   truth in one place.
--
-- H7b scope (this slice):
--   - 2 new tables: customer_invites, customer_credentials
--   - 2 custom indexes on customer_invites (token + customer)
--   - 0 custom indexes on customer_credentials (the PK IS
--     the lookup index)
--   - Drizzle schema: §M extends with customerInvites +
--     customerCredentials
--   - src/lib/portal-auth.ts extends with magic-link helpers
--     (createCustomerMagicLink, lookupCustomerMagicLink,
--     consumeCustomerMagicLink) + password helpers
--     (hashCustomerPassword, verifyCustomerPassword,
--     checkCustomerPasswordComplexity)
--   - src/routes/customer.ts: 4 new routes
--     (magic-link request/verify, login, logout)
--   - src/lib/email-templates.ts: customerMagicLink template
--   - NO customer_messages table (deferred to H7c)
--   - NO /portal/* UI (deferred to H7c)
--   - NO org-admin "enable portal access" UI (deferred to
--     H7c; for H7b, the org admin can set the flag via the
--     existing PATCH /api/customers/:id)
--
-- H7b tests (~17 new, total 1307 -> 1324):
--   - 4 schema-read on the 2 new tables
--   - 4 source-read on this migration
--   - 1 cross-source (Drizzle schema ↔ migration agree on
--     FK + column shape)
--   - 4 unit tests on the password helpers (hash +
--     verify + complexity rule round-trip)
--   - 4 source-read + route-shape tests on the 4 new
--     routes (/api/customer/magic-link/request +
--     /verify + /login + /logout)
--
-- H7b live-verify at scripts/verify-h7b-customer-auth.cjs:
--   Local D1: apply migration 0050, assert 2 new tables +
--   2 indexes + sample INSERT/SELECT round-trip.
--   tidyhq.app: full magic-link flow end-to-end — request
--   link (D1 INSERT customer_invites row + email fires
--   via trySendEmail) → verify token → session created →
--   /api/customer/me returns 200 → logout → 401. Plus
--   the password sign-in path: 5 wrong passwords → 429,
--   right password → 200 + session. Self-healing per the
--   H1f pattern.

-- ----------------------------------------------------------------------------
-- 1. customer_invites — the magic-link token store
-- ----------------------------------------------------------------------------
--
-- One row per magic-link request. Created by the
-- /api/customer/magic-link/request endpoint when a customer
-- asks for a sign-in link. Looked up by the
-- /api/customer/magic-link/verify endpoint when the
-- customer clicks the link. Deleted on use (single-use)
-- OR on the org admin's "disable portal access" action
-- (which wipes all pending invites for the customer).
--
-- The token column has a UNIQUE INDEX so the verify
-- endpoint can look up the invite by token in O(1).
-- 32-char base64url = 256 bits of entropy (per the
-- generateCustomerMagicLinkToken helper in portal-auth.ts).
--
-- expires_at: epoch ms. The verify endpoint checks this;
-- an expired token returns 410 Gone with "This link has
-- expired. Request a new one." Magic-link TTL is 15 min
-- (matches better-auth's email verification TTL —
-- CUSTOMER_MAGIC_LINK_TTL_MS in portal-auth.ts).
--
-- ip + user_agent: the request IP and UA at request time.
-- Stored for the audit log (the verify endpoint writes a
-- customer_portal_audit_log row with this metadata) +
-- for the future /portal/settings page.
--
-- consumed_at: NULL until the customer completes the
-- verify (uses the link). The route handler DELETEs the
-- row on successful use (single-use); the consumed_at
-- column is a belt-and-suspenders timestamp for the
-- "show me invites that were used > 1 hour after request"
-- follow-up analysis. Today, the row is hard-deleted on
-- use; the consumed_at column is a placeholder for a
-- future soft-delete migration if we ever want to
-- preserve the invite history.
CREATE TABLE IF NOT EXISTS customer_invites (
  id TEXT PRIMARY KEY,
  -- FK to customers.id. CASCADE on delete: if the
  -- customer is hard-deleted, the invite goes too.
  customer_id TEXT NOT NULL
    REFERENCES customers(id) ON DELETE CASCADE,
  -- FK to organizations.id. Denormalized for the
  -- "show me all pending invites for this org" admin
  -- view (H7c).
  org_id TEXT NOT NULL
    REFERENCES organizations(id) ON DELETE CASCADE,
  -- 32-char base64url token (per CUSTOMER_MAGIC_LINK_TTL_MS
  -- in portal-auth.ts). 256 bits of entropy. UNIQUE so
  -- the verify endpoint can look up the invite by token
  -- in O(1).
  token TEXT NOT NULL UNIQUE,
  -- Epoch ms when the invite was created (for the TTL
  -- check + the audit log).
  created_at INTEGER NOT NULL,
  -- Epoch ms when the invite expires (created_at +
  -- CUSTOMER_MAGIC_LINK_TTL_MS in ms). The verify endpoint
  -- checks this; an expired token returns 410 Gone.
  expires_at INTEGER NOT NULL,
  -- The request IP at request time. Stored for the audit
  -- log metadata.
  ip TEXT,
  -- The request UA at request time. Same as IP — for
  -- the audit log.
  user_agent TEXT,
  -- NULL until the customer uses the link. Belt-and-
  -- suspenders timestamp for the future "show me invite
  -- usage" admin view.
  consumed_at INTEGER
);

-- The verify-endpoint hot path: "find the invite by
-- token". The UNIQUE on token already creates an index;
-- this declaration makes the intent explicit.
CREATE INDEX IF NOT EXISTS customer_invites_token_idx
  ON customer_invites(token);

-- The org-admin "show me all pending invites for this
-- customer" hot path (H7c). The "revoke all invites for
-- this customer" hot path on the org-admin "disable
-- portal access" action (H7c).
CREATE INDEX IF NOT EXISTS customer_invites_customer_id_idx
  ON customer_invites(customer_id);

-- ----------------------------------------------------------------------------
-- 2. customer_credentials — the password store
-- ----------------------------------------------------------------------------
--
-- One row per customer with a password set. NOT created
-- on the magic-link verify (the customer signs in via
-- magic link with no password row). The H7c password-set
-- UI inserts a row when the customer picks "set a
-- password for faster sign-in".
--
-- The hash is PBKDF2-SHA256, 100k iterations, the same
-- algorithm service_provider_credentials (0048) uses.
-- The encoded string is self-describing
-- (`pbkdf2$100000$<salt-b64url>$<hash-b64url>`) so a
-- future upgrade to argon2id can co-exist.
--
-- 100k iterations is the Workers runtime ceiling (per the
-- H2b closeout — requesting 600k returns "iteration
-- counts above 100000 are not supported"). For the
-- customer threat model (the customer is a "casual" user
-- per TIER-AUDIT §1.2; the magic-link is the primary
-- sign-in path; the password is a convenience), 100k is
-- acceptable.
--
-- last_login_at: epoch ms of the most recent successful
-- sign-in via the password path. Magic-link sign-ins
-- don't update this column (they're a different event;
-- the audit log captures them under 'session_created').
--
-- failed_attempts: consecutive failed sign-ins via the
-- password path. Resets to 0 on success. When it crosses
-- 5 (per the H1a rule, locked 2026-08-15), locked_until
-- is set to now() + 15 min.
--
-- The per-customer lockout is separate from the per-email
-- bucket (the H1a rate-limit). An attacker brute-forcing
-- a known email gets locked at the per-email bucket AND
-- at the per-customer row — defense in depth.
CREATE TABLE IF NOT EXISTS customer_credentials (
  -- 1:1 with customers. PK is the customer id, NOT a
  -- separate synthetic id — a customer has at most one
  -- password row, ever.
  customer_id TEXT PRIMARY KEY
    REFERENCES customers(id) ON DELETE CASCADE,
  -- The PBKDF2-encoded hash. Full string, self-describing.
  -- See the H7b hashCustomerPassword + verifyCustomerPassword
  -- helpers in src/lib/portal-auth.ts.
  password_hash TEXT NOT NULL,
  -- Epoch ms of the most recent successful password
  -- sign-in. NULL until the first successful sign-in
  -- after the password was set.
  last_login_at INTEGER,
  -- Consecutive failed password sign-ins. Resets on
  -- success. When it crosses 5 (per the H1a rule),
  -- locked_until is set.
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  -- Epoch ms when the per-customer lockout expires.
  -- NULL = not locked. The /api/customer/login path
  -- checks this; a locked customer is rejected with
  -- 429 + Retry-After.
  locked_until INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
