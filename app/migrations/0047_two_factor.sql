-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0047: Add the two_factor_enabled flag to user +
--                  Create the two_factor table for TOTP secrets
--                  (v2 M2+ H1c — MFA / TOTP, 2026-08-15)
--
-- Per DB-HARDEN.md §1.3 + §1.12 (locked 2026-08-15, H1c scope):
--   - The user.twoFactorEnabled boolean flag is managed by
--     better-auth's `twoFactor` plugin. When true, the user must
--     complete a 6-digit TOTP challenge on every sign-in.
--   - The two_factor table holds the per-user TOTP secret
--     (base32-encoded) + 10 bcrypt/scrypt-hashed backup codes.
--     Managed by better-auth; we don't write to it directly.
--
-- The twoFactor plugin's schema (from
-- better-auth/dist/plugins/two-factor/schema.mjs):
--   user.twoFactorEnabled  — boolean, default false
--   twoFactor:
--     id                    — PK
--     secret                — base32 TOTP secret (server-side only)
--     backupCodes           — JSON array of hashed recovery codes
--     userId                — FK to user.id
--     verified              — has the user confirmed the TOTP code yet?
--     failedVerificationCount — consecutive failed TOTP attempts
--     lockedUntil           — epoch ms; per-user TOTP lock window
--     createdAt / updatedAt — standard epoch ms timestamps
--
-- Why we hand-write this migration (not pnpm db:generate):
--   The Drizzle schema in src/db/schema.ts now declares the table
--   + the user.twoFactorEnabled column, so a re-run of
--   `pnpm db:generate` would produce a (near-)identical
--   migration. We write it by hand to keep the layout consistent
--   with migrations/0046_auth_rate_limits.sql (deeply commented,
--   rationale-first) and to avoid the diff churn that the
--   generate command can introduce. The generated migration
--   should be byte-equivalent to this one; if a future change
--   produces a diff, treat the generated migration as the
--   source of truth and update this one to match.
--
-- Q1.1 (locked 2026-08-15): MFA is OPTIONAL for Solo / Pro /
-- Business tiers, REQUIRED for the Corporate tier. The gate
-- itself is in lib/auth-mfa.ts `isMfaRequiredForOrg` — the
-- schema here is tier-agnostic; the policy lives in code.
--
-- accountLockout config (locked 2026-08-15, see auth.ts):
--   5 failed TOTP/backup-code attempts in a row -> 15 min lock.
--   This is enforced by better-auth's built-in accountLockout
--   option, which writes failedVerificationCount + lockedUntil
--   in the two_factor table.
--
-- Why D1, not Cloudflare KV (same reason as 0046):
--   The verify path is read-once-per-attempt. D1 single-row read
--   latency (~5ms) is fine; KV eventual consistency would let an
--   attacker bypass the lockout by hammering from multiple
--   regions.
--
-- Why a separate table (not a column on user):
--   The secret + backup codes are per-user auth material that
--   must NEVER be returned by a session-bearing request. The
--   user table is the "session-bearing" table; co-locating the
--   secret there is a leak risk. better-auth's schema isolates
--   the secret in a separate table; we follow that.
--
-- Verification:
--   - 2 schema-read tests assert the user.twoFactorEnabled
--     column + the two_factor table exist
--   - 1 source-read test asserts the migration file declares
--     the schema above
--   - The 8-test H1c test suite covers the wiring (auth.ts
--     has the plugin enabled, routes/app.ts has the 3 new
--     pages, lib/auth-mfa.ts has the 3 helpers)
--   - Live-verify at scripts/verify-h1c-mfa-totp.cjs: 6 steps
--     (enroll -> QR scan -> verify code -> regenerate backup
--     codes -> sign-in challenge -> disable on a free-tier user)

-- ----------------------------------------------------------------------------
-- 1. user.twoFactorEnabled
-- ----------------------------------------------------------------------------
--
-- Boolean flag, default false. Better-auth sets this to true on
-- the first successful TOTP verify (i.e. the user has confirmed
-- they own the TOTP secret). The flag is the source of truth for
-- "is MFA on for this user?"; the two_factor table is the data
-- store.
--
-- We use INTEGER 0/1 (not TEXT 'true'/'false') to match the
-- project's existing convention (see user.emailVerified, which is
-- integer { mode: 'boolean' }).
ALTER TABLE user ADD COLUMN two_factor_enabled INTEGER NOT NULL DEFAULT 0;

-- ----------------------------------------------------------------------------
-- 2. two_factor (TOTP enrollment data)
-- ----------------------------------------------------------------------------
--
-- One row per user that has started (or completed) TOTP
-- enrollment. The plugin's `enable` endpoint creates a row with
-- `verified = false` + the secret; the `verify` endpoint flips
-- `verified = true` + the user.twoFactorEnabled column to true
-- on the first valid code submission.
--
-- Indexes:
--   - two_factor_user_id_idx covers the per-user SELECT on every
--     verify attempt (the hot path).
--   - two_factor_locked_until_idx covers the (deferred-to-H1.1)
--     "show all currently locked users" admin view + any future
--     cron sweep of expired locks.
CREATE TABLE IF NOT EXISTS two_factor (
  id TEXT PRIMARY KEY,
  -- Base32 TOTP secret. Server-side only — better-auth's plugin
  -- sets `returned: false` so the secret is never serialized in
  -- a session / API response. The client only sees the secret
  -- indirectly via the otpauth:// URI in the QR code during the
  -- initial enroll flow.
  secret TEXT NOT NULL,
  -- JSON array of bcrypt/scrypt-hashed one-time recovery codes.
  -- 10 codes by default (see lib/auth-mfa.ts). Each code is
  -- 8 chars of base32 (5 bytes). The hash format is opaque —
  -- better-auth's plugin owns the verify path; our
  -- `verifyRecoveryCode` helper re-uses the same algorithm
  -- when a user regenerates their codes.
  backup_codes TEXT NOT NULL,
  -- FK to user.id. CASCADE on delete: when the user is deleted
  -- (rare; no soft-delete in v1 per the schema header), the TOTP
  -- row goes with them. Re-enroll creates a new row.
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  -- Has the user confirmed the TOTP code? false during the
  -- pending-enroll window (between secret generation and the
  -- first valid code submission). Once verified, the user can
  -- sign in with TOTP. Note: this column is managed by
  -- better-auth; the user.twoFactorEnabled flag is the source
  -- of truth for "MFA on?", this column is the source of truth
  -- for "did the initial confirm happen yet?".
  verified INTEGER NOT NULL DEFAULT 1,
  -- Consecutive failed TOTP/backup-code attempts. Resets to 0 on
  -- a successful verify. When it crosses the lockout threshold
  -- (5 per better-auth's accountLockout config), `locked_until`
  -- is set.
  failed_verification_count INTEGER NOT NULL DEFAULT 0,
  -- Epoch ms when the per-user TOTP lock expires. NULL = not
  -- locked. The verify path checks this on every attempt; a
  -- locked user is rejected with 429 + Retry-After.
  locked_until INTEGER,
  -- Standard created_at / updated_at in epoch ms (the project
  -- convention; see AGENTS.md §"NO timestamps in DATETIME").
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- The per-user hot-path read on every verify attempt. Covered by
-- the WHERE user_id = ? clause.
CREATE INDEX IF NOT EXISTS two_factor_user_id_idx ON two_factor(user_id);

-- The admin-view + cron-sweep read: "find all currently-locked
-- users" (a future /app/settings/security surface may surface
-- this for org admins).
CREATE INDEX IF NOT EXISTS two_factor_locked_until_idx ON two_factor(locked_until);
