-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0046: Create the auth_rate_limits table
--                  (v2 M2+ H1a — login UX foundation, 2026-08-15)
--
-- Per DB-HARDEN.md §1.3 + §1.4 (locked 2026-08-15, H1a scope):
--   The auth_rate_limits table backs the rate-limit + brute-force
--   lockout middleware on /api/auth/* endpoints. Without it, we have
--   no defense against credential-stuffing or password-spray attacks
--   on the sign-in form.
--
-- The "key" is a per-bucket string that scopes the rate limit:
--   - 'login:<email>'      — failed sign-in attempts for one email
--   - 'signup:<ip>'        — sign-ups from one IP (max 3 / hour)
--   - 'forget:<email>'     — forget-password requests for one email
--                            (max 3 / hour; non-enumeration-aware)
--   - 'verify:<email>'     — email verification resend (H1b; deferred)
--   - 'mfa:<userId>'       — failed TOTP attempts (H1c; deferred)
--
-- The rate-limit + lockout policy (locked 2026-08-15):
--   - Sign-in:  5 failed attempts in 10 min  -> 15 min lock
--   - Sign-up:  3 attempts per IP per hour   -> 1 hour lock
--   - Forget:   3 attempts per email per hour -> 1 hour lock
--
-- Why a separate table from usageEvents:
--   usageEvents is append-only product analytics (13-month retention).
--   auth_rate_limits is a counter that needs to be UPDATED in place
--   on every failed attempt. The two tables have different retention
--   policies and different access patterns (counter vs. event log).
--   Mixing them would either bloat the analytics table OR require
--   separate retention logic on a single table — both ugly.
--
-- Why D1, not Cloudflare KV:
--   Rate-limit reads happen on every sign-in attempt. D1 single-row
--   read latency (~5ms) is fine; KV eventual consistency (~60s for
--   writes to propagate) would let attackers bypass the limit by
--   hammering the endpoint from multiple regions. D1 is the right
--   tool for this.
--
-- Schema design:
--   - key TEXT NOT NULL: the bucket key. NOT unique — the same key
--     can have multiple rows in flight (e.g. one row per
--     distributed-client race), but in practice the middleware
--     does a SELECT then INSERT-or-UPDATE on a single row. The
--     `auth_rate_limits_key_idx` index covers the SELECT.
--   - attempts: running counter. Reset to 1 on first attempt; +1 on
--     each subsequent attempt within the window. Reset to 0 on
--     successful sign-in (the sign-in handler clears the row).
--   - locked_until: epoch ms when the lock expires. NULL = not
--     locked. The middleware checks this on every request: if
--     locked_until > now, the request is rejected with 429.
--   - The `auth_rate_limits_locked_until_idx` index supports the
--     "show me all currently locked keys" admin view (a future
--     /app/settings/security surface may surface this).
--
-- Retention: rows are cleaned up by a cron after 24 hours of
-- inactivity (the rate-limit window is at most 15 min, so 24h is
-- plenty of headroom). The cron is out of scope for H1a; the
-- raw table is small (one row per active bucket, hundreds at
-- most per day) and the build-up is bounded by hand.
--
-- Verification:
--   - 3 schema-read tests assert the table + 2 indexes exist
--   - 4 source-read tests assert the middleware is wired into
--     the 3 auth endpoints
--   - 3 route smoke tests assert the lockout behavior end-to-end
--     (5 wrong passwords -> 429, 3 signups from same IP -> 429,
--     3 forget-passwords from same email -> 429)

CREATE TABLE IF NOT EXISTS auth_rate_limits (
  id TEXT PRIMARY KEY,
  -- The bucket key. Format: '<action>:<scope>' where action is
  -- one of {login, signup, forget, verify, mfa} and scope is an
  -- email, IP, or user id. NOT unique by design — the middleware
  -- does SELECT-then-UPDATE-or-INSERT in a single transaction,
  -- and a unique constraint would require either a separate
  -- dedupe key or ON CONFLICT, neither of which is needed for
  -- a low-write volume bucket.
  key TEXT NOT NULL,
  -- Running counter of attempts within the current window. Reset
  -- to 1 on first attempt; +1 on each subsequent attempt. The
  -- middleware checks this against the action's threshold (5 for
  -- sign-in, 3 for sign-up + forget) and locks when exceeded.
  attempts INTEGER NOT NULL DEFAULT 1,
  -- Epoch ms when the lock expires. NULL = not locked. The
  -- middleware checks `locked_until > now` on every request and
  -- rejects with 429 if true. The cron (out of scope for H1a)
  -- can sweep expired locks but the runtime check ignores them
  -- anyway — the row stays around for the audit log.
  locked_until INTEGER,
  -- Standard created_at / updated_at in epoch ms (the project
  -- convention; see AGENTS.md §"NO timestamps in DATETIME").
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- The hot-path read: "fetch the current bucket for this key" on
-- every auth attempt. Covered by the WHERE key = ? clause.
CREATE INDEX IF NOT EXISTS auth_rate_limits_key_idx ON auth_rate_limits(key);

-- The admin-view + cron-sweep read: "find all keys locked
-- before <X>" (or "find all currently-locked keys for the
-- future security settings page).
CREATE INDEX IF NOT EXISTS auth_rate_limits_locked_until_idx ON auth_rate_limits(locked_until);
