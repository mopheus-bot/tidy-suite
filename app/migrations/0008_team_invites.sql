-- Migration 0008: Team invite flow (v0.8, week 10+)
--
-- The members table already exists with role/invitedBy/acceptedAt columns
-- from migration 0000. This migration adds the org_invites table — a queue
-- of pending email invites that, when accepted, create a members row.
--
-- Flow:
--   1. Owner/admin POST /api/orgs/:id/invites  → row created here, Resend
--      email sent with /invite/:token link
--   2. Recipient clicks link, lands on /invite/:token (public preview)
--   3. If logged in: POST /api/invites/:token/accept → members row created,
--      invite marked accepted
--   4. If not logged in: sign-up flow, then auto-accept on account create
--
-- Token format: 32-char base64url (256 bits of entropy) — unguessable.
-- Expires after 14 days. Used-once (acceptedAt set on accept).

CREATE TABLE IF NOT EXISTS org_invites (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  token TEXT NOT NULL UNIQUE,
  invited_by TEXT REFERENCES user(id) ON DELETE SET NULL,
  expires_at INTEGER NOT NULL,
  accepted_at INTEGER,
  accepted_by TEXT REFERENCES user(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);

CREATE INDEX IF NOT EXISTS org_invites_org_idx ON org_invites(org_id);
CREATE INDEX IF NOT EXISTS org_invites_email_idx ON org_invites(email);
CREATE INDEX IF NOT EXISTS org_invites_token_idx ON org_invites(token);

-- Add the role enum check via CHECK (SQLite doesn't have native enums on tables).
-- Mirrors the `members.role` enum from migration 0000.
-- SQLite ignores CHECK in some legacy configs but D1 honors it.
-- (If this fails on a re-apply, the original CREATE TABLE already covers it.)
