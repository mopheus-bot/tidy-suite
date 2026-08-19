-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0062: outbound_emails table (H8.1 — 2026-08-17)
--
-- Per DB-HARDEN.md §7.3 (H8.1 sub-slice spec — Core data model + API):
--   The H8 email preview page intercepts every operator-actionable
--   email send. The flow: the route creates an `outbound_emails`
--   row with status='draft', then 302s the operator to the preview
--   page. The preview page shows the recipient, subject, body, and
--   the dynamic variables. The operator can edit, then send/cancel/
--   save-draft. The send endpoint transitions the row to status='sent'
--   + writes the resend_message_id.
--
-- Why a separate table (not just columns on email_log):
--   - email_log is the human-readable history (per-org chronological,
--     surfaced in the Outbound view). It's append-only.
--   - outbound_emails is the pre-send composition (the draft + the
--     variable snapshot). It's lifecycle-aware (draft → sent/cancelled/
--     failed) + mutable (the operator can edit the draft before
--     sending).
--   - Two tables, two retention rules. email_log keeps a record of
--     what was sent; outbound_emails keeps a record of what was
--     composed (including the drafts that never went out).
--
-- Why org_id is NOT NULL + has a FK:
--   Per the H6 audit, every org-scoped table is org_id NOT NULL with
--   a FK to organizations(id). The CI guard enforces this on
--   INSERTs. The H6.2 per-table source-read test verifies every
--   consumer applies a scoping filter.
--
-- The CHECK constraint on status mirrors the Drizzle enum
-- ('draft' | 'sent' | 'cancelled' | 'failed'). SQLite CHECK
-- constraints are enforced.
--
-- The 3 indexes:
--   - (org_id, user_id): the per-operator draft list
--   - status: the "show me drafts" filter
--   - created_at: the "newest first" sort
--
-- Migration is idempotent in dev (no DROP/CREATE pair).
-- FK behavior:
--   - org_id → organizations(id) CASCADE. Hard-deletes of the org
--     remove the org's outbound_emails rows (mirrors most other
--     org-scoped tables).
--   - user_id → user(id) RESTRICT. The operator who composed the
--     email cannot be hard-deleted while they have outbound_emails
--     rows (the app must soft-delete first). Mirrors customer_messages
--     operator_user_id behavior, but more strict because the
--     operator is the canonical composer (not best-effort).

CREATE TABLE IF NOT EXISTS outbound_emails (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  template TEXT NOT NULL,
  variables TEXT NOT NULL,
  to_address TEXT NOT NULL,
  from_address TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_html TEXT NOT NULL,
  body_text TEXT NOT NULL,
  personal_note TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'cancelled', 'failed')),
  sent_at INTEGER,
  failure_reason TEXT,
  resend_message_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES user(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS outbound_emails_org_user_idx ON outbound_emails(org_id, user_id);
CREATE INDEX IF NOT EXISTS outbound_emails_status_idx ON outbound_emails(status);
CREATE INDEX IF NOT EXISTS outbound_emails_created_at_idx ON outbound_emails(created_at);
