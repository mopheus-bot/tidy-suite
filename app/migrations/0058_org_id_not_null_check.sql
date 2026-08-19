-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0058: org_id NOT NULL trigger guards (H4.2 — 2026-08-17)
--
-- Per DB-HARDEN.md §4 (H4 — queryByOrg + CI guard, RLS-lite at the app layer):
--   "Migration: add a `CHECK (org_id IS NOT NULL)` constraint to every table
--   that has an `orgId` column. SQLite supports CHECK constraints, and D1
--   supports them. This is a defense-in-depth layer at the DB level — even
--   if a route handler drops the orgId filter, the DB rejects the row insert."
--
-- The app-layer helper (src/lib/db-safety.ts, H4.1) is the primary
-- defense: every SELECT/UPDATE/DELETE on an org-scoped table MUST be
-- funneled through queryByOrg/updateByOrg/deleteByOrg. The CI guard
-- (scripts/ci-guard-raw-queries.ts, H4.4) prevents new raw queries
-- from leaking in.
--
-- This migration is the SECOND layer: even if the app-layer guard
-- fails (a forgotten helper, a race condition, a buggy migration that
-- does an INSERT without org_id), the trigger guard rejects the row
-- insert.
--
-- -------------------------------------------------------------------------
-- Why TRIGGERS, not CHECK CONSTRAINTS:
--   D1's SQLite dialect does NOT support `ALTER TABLE ... ADD CONSTRAINT`.
--   SQLite's ALTER TABLE only supports RENAME, RENAME COLUMN, ADD COLUMN,
--   and DROP COLUMN — no ADD CONSTRAINT form. The original H4 spec
--   (`ADD CONSTRAINT ... CHECK ...`) was written without testing against
--   D1, and raised `near "CONSTRAINT": syntax error at offset 82` on the
--   first deploy attempt 2026-08-17 01:31 EDT.
--
--   The trigger approach is the standard SQLite workaround for adding
--   a CHECK-style constraint to an existing table without recreating
--   the table. The trigger raises SQLITE_CONSTRAINT with a clear
--   message ("org_id is required for <table>") on any NULL insert.
--   This is functionally equivalent to a CHECK constraint for the
--   org_id-not-null case (the only kind of "constraint" we need).
--
--   Tradeoff vs. CHECK constraint:
--     + Works in D1 (CHECK doesn't)
--     + Clear error message on violation
--     - Trigger fires per-row (small overhead, ~10us per INSERT)
--     - Trigger doesn't show up in `pragma table_info` (less discoverable)
--     - Trigger doesn't show up in Drizzle's schema introspection
--   The tradeoff is acceptable for H4.2: the trigger is a defense-in-
--   depth backstop, not the primary defense.
--
-- -------------------------------------------------------------------------
-- Pre-deploy audit (2026-08-17, prod):
--   38 tables in the schema have `orgId: text('org_id')`. Of those:
--     - 35 have `.notNull()` on the orgId field (and 0 NULL rows on prod)
--     - 1  (dashboard_layouts) has `.primaryKey()` on orgId (effectively
--          NOT NULL; 0 NULL rows on prod)
--     - 2  are INTENTIONALLY NULLABLE (skipped from this migration):
--          * `building_templates` — system templates for all orgs
--            (11 NULL rows = 11 real system templates: Office, Medical,
--            School, Restaurant, Gym, Bank, Church, Co-working,
--            Apartments, Daycare, Residential. Cleaned up 1 verify-test
--            template on 2026-08-17 before the audit.)
--          * `stripe_events` — pre-org events + test webhooks
--            (4 NULL rows were all test webhooks from a prior verify
--            script; cleaned up on 2026-08-17 before the audit.)
--   Total: 36 tables get the trigger guard + 2 tables skipped.
--
-- No backfill migration is needed because the only NULL rows are in
-- the 2 intentionally-nullable tables that are SKIPPED.

-- =========================================================================
-- Section 1: 36 BEFORE INSERT triggers (one per org-scoped table)
-- =========================================================================
--
-- Each trigger raises SQLITE_CONSTRAINT with a clear message if a
-- row is inserted with NULL org_id. The trigger fires per-row, so
-- the overhead is ~10us per INSERT. The trigger name is
-- `<table>_org_id_required_insert` so a future agent can drop or
-- inspect it via DROP TRIGGER / sqlite_master.

CREATE TRIGGER IF NOT EXISTS members_org_id_required_insert
BEFORE INSERT ON members
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for members');
END;

CREATE TRIGGER IF NOT EXISTS permission_grants_org_id_required_insert
BEFORE INSERT ON permission_grants
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for permission_grants');
END;

CREATE TRIGGER IF NOT EXISTS org_invites_org_id_required_insert
BEFORE INSERT ON org_invites
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for org_invites');
END;

CREATE TRIGGER IF NOT EXISTS price_profiles_org_id_required_insert
BEFORE INSERT ON price_profiles
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for price_profiles');
END;

CREATE TRIGGER IF NOT EXISTS customers_org_id_required_insert
BEFORE INSERT ON customers
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for customers');
END;

CREATE TRIGGER IF NOT EXISTS prospects_org_id_required_insert
BEFORE INSERT ON prospects
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for prospects');
END;

CREATE TRIGGER IF NOT EXISTS buildings_org_id_required_insert
BEFORE INSERT ON buildings
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for buildings');
END;

CREATE TRIGGER IF NOT EXISTS bids_org_id_required_insert
BEFORE INSERT ON bids
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for bids');
END;

CREATE TRIGGER IF NOT EXISTS contracts_org_id_required_insert
BEFORE INSERT ON contracts
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for contracts');
END;

CREATE TRIGGER IF NOT EXISTS bid_templates_org_id_required_insert
BEFORE INSERT ON bid_templates
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for bid_templates');
END;

CREATE TRIGGER IF NOT EXISTS invoices_org_id_required_insert
BEFORE INSERT ON invoices
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for invoices');
END;

CREATE TRIGGER IF NOT EXISTS email_log_org_id_required_insert
BEFORE INSERT ON email_log
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for email_log');
END;

CREATE TRIGGER IF NOT EXISTS invoice_reminders_org_id_required_insert
BEFORE INSERT ON invoice_reminders
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for invoice_reminders');
END;

CREATE TRIGGER IF NOT EXISTS bids_followups_org_id_required_insert
BEFORE INSERT ON bids_followups
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for bids_followups');
END;

CREATE TRIGGER IF NOT EXISTS bid_share_tokens_org_id_required_insert
BEFORE INSERT ON bid_share_tokens
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for bid_share_tokens');
END;

CREATE TRIGGER IF NOT EXISTS audit_log_org_id_required_insert
BEFORE INSERT ON audit_log
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for audit_log');
END;

CREATE TRIGGER IF NOT EXISTS usage_events_org_id_required_insert
BEFORE INSERT ON usage_events
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for usage_events');
END;

CREATE TRIGGER IF NOT EXISTS usage_rollups_org_id_required_insert
BEFORE INSERT ON usage_rollups
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for usage_rollups');
END;

CREATE TRIGGER IF NOT EXISTS trial_events_org_id_required_insert
BEFORE INSERT ON trial_events
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for trial_events');
END;

CREATE TRIGGER IF NOT EXISTS concierge_tickets_org_id_required_insert
BEFORE INSERT ON concierge_tickets
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for concierge_tickets');
END;

CREATE TRIGGER IF NOT EXISTS schedule_entries_org_id_required_insert
BEFORE INSERT ON schedule_entries
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for schedule_entries');
END;

CREATE TRIGGER IF NOT EXISTS crews_org_id_required_insert
BEFORE INSERT ON crews
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for crews');
END;

CREATE TRIGGER IF NOT EXISTS crew_members_org_id_required_insert
BEFORE INSERT ON crew_members
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for crew_members');
END;

CREATE TRIGGER IF NOT EXISTS crew_membership_history_org_id_required_insert
BEFORE INSERT ON crew_membership_history
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for crew_membership_history');
END;

CREATE TRIGGER IF NOT EXISTS time_entries_org_id_required_insert
BEFORE INSERT ON time_entries
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for time_entries');
END;

-- dashboard_layouts uses `orgId: text('org_id').primaryKey()` (not .notNull()),
-- so the column is already effectively NOT NULL. The trigger guard
-- is technically redundant (PK columns can't be NULL in SQLite) but
-- we add it anyway for documentation + future-proofing (if the PK
-- constraint is ever dropped, the trigger still protects us).
CREATE TRIGGER IF NOT EXISTS dashboard_layouts_org_id_required_insert
BEFORE INSERT ON dashboard_layouts
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for dashboard_layouts');
END;

CREATE TRIGGER IF NOT EXISTS chat_sessions_org_id_required_insert
BEFORE INSERT ON chat_sessions
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for chat_sessions');
END;

CREATE TRIGGER IF NOT EXISTS service_providers_org_id_required_insert
BEFORE INSERT ON service_providers
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for service_providers');
END;

CREATE TRIGGER IF NOT EXISTS service_provider_audit_log_org_id_required_insert
BEFORE INSERT ON service_provider_audit_log
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for service_provider_audit_log');
END;

CREATE TRIGGER IF NOT EXISTS service_provider_invites_org_id_required_insert
BEFORE INSERT ON service_provider_invites
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for service_provider_invites');
END;

CREATE TRIGGER IF NOT EXISTS service_provider_clock_events_org_id_required_insert
BEFORE INSERT ON service_provider_clock_events
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for service_provider_clock_events');
END;

CREATE TRIGGER IF NOT EXISTS service_provider_notes_org_id_required_insert
BEFORE INSERT ON service_provider_notes
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for service_provider_notes');
END;

CREATE TRIGGER IF NOT EXISTS service_provider_photos_org_id_required_insert
BEFORE INSERT ON service_provider_photos
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for service_provider_photos');
END;

CREATE TRIGGER IF NOT EXISTS customer_portal_audit_log_org_id_required_insert
BEFORE INSERT ON customer_portal_audit_log
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for customer_portal_audit_log');
END;

CREATE TRIGGER IF NOT EXISTS customer_invites_org_id_required_insert
BEFORE INSERT ON customer_invites
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for customer_invites');
END;

CREATE TRIGGER IF NOT EXISTS customer_messages_org_id_required_insert
BEFORE INSERT ON customer_messages
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for customer_messages');
END;

-- =========================================================================
-- Section 2: query_guard_audit table (H4.4 observability)
-- =========================================================================
--
-- Per DB-HARDEN.md §4.3 (the original spec):
--   "New table: query guard audit log (tracks when the guard fires,
--    for observability)"
--
-- This table is the future home for the H4.4 CI guard's audit log. The
-- H4.4 slice writes to it on every guard hit (pass/fail) so the team
-- can see which files have raw queries + the trend over time. The
-- table is created in H4.2 (this migration) so the H4.4 helper can
-- write to it without a follow-up migration.
--
-- The query_guard_audit table itself does NOT need the org_id
-- trigger guard — it's a system-level observability table, not an
-- org-scoped data table. (Rows are written by the CI guard, not by
-- a per-org request flow.)

CREATE TABLE IF NOT EXISTS query_guard_audit (
  id TEXT PRIMARY KEY,
  file_path TEXT NOT NULL,             -- e.g. "app/src/routes/bids.ts"
  line_number INTEGER NOT NULL,
  query_type TEXT NOT NULL,            -- 'select' | 'update' | 'delete' | 'insert'
  table_name TEXT NOT NULL,
  guard_result TEXT NOT NULL,          -- 'pass' | 'fail'
  reason TEXT,                         -- why it failed (NULL on pass)
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS query_guard_audit_created_at_idx ON query_guard_audit(created_at);
CREATE INDEX IF NOT EXISTS query_guard_audit_guard_result_idx ON query_guard_audit(guard_result);

-- =========================================================================
-- Section 3: skipped tables (intentionally nullable — for the doc trail)
-- =========================================================================
--
-- `building_templates` — system templates (Office, Medical, School, etc.)
--   are available to all orgs and have NULL org_id by design. Per-org
--   templates (created via the "Save as template" flow) have a real
--   org_id. The trigger guard would break the system-template model,
--   so this table is intentionally skipped.
--
-- `stripe_events` — Stripe webhook events that come in before any org
--   context is established (e.g. the `customer.subscription.created`
--   event for a new signup flow) have NULL org_id by design. Test
--   webhooks from verify scripts also have NULL org_id (they're test
--   artifacts). The trigger guard would break the webhook ingestion
--   flow, so this table is intentionally skipped.
--
-- Both tables are NOT protected by the DB-level trigger guard. They
-- ARE still protected at the app layer: the CI guard (H4.4) flags any
-- raw query on these tables as a SOFT warn (logged to query_guard_audit
-- but does not fail the build). The app-layer guard is sufficient for
-- the data-model reasons stated above; the DB-level guard is a
-- defense-in-depth that doesn't apply.
--
-- If a future requirement tightens this (e.g. "all stripe events MUST
-- have an org_id"), the fix is:
--   1. Backfill: assign the org_id based on the Stripe customer /
--      subscription / event payload.
--   2. Add the trigger guard via a follow-up migration.
-- That's a separate scope, not part of H4.
