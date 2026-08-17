-- Migration 0058: org_id NOT NULL CHECK constraints (H4.2 — 2026-08-17)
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
-- does an INSERT without org_id), the CHECK constraint rejects the
-- row at the DB level.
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
--   Total: 36 tables get the CHECK constraint + 2 tables skipped.
--
-- No backfill migration is needed because the only NULL rows are in
-- the 2 intentionally-nullable tables that are SKIPPED.
--
-- -------------------------------------------------------------------------
-- Why one ALTER TABLE per statement (NOT a multi-table batch):
--   D1's parser does NOT support `ALTER TABLE ... ADD COLUMN a, ADD COLUMN b`
--   as a single statement (caught in migration 0055; the split is the
--   load-bearing pattern for D1 migrations). The same is true for
--   `ALTER TABLE ... ADD CONSTRAINT ... CHECK ... , ADD CONSTRAINT ...`:
--   one ALTER TABLE per constraint. This file is therefore 36 separate
--   ALTER statements + 1 CREATE TABLE.
--
-- Each ALTER TABLE statement adds a named CHECK constraint. The constraint
-- name is `<table>_org_id_required` so a future error message can point to
-- the right table.

-- =========================================================================
-- Section 1: 36 ALTER TABLE statements (CHECK constraint per table)
-- =========================================================================

ALTER TABLE members
  ADD CONSTRAINT members_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE permission_grants
  ADD CONSTRAINT permission_grants_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE org_invites
  ADD CONSTRAINT org_invites_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE price_profiles
  ADD CONSTRAINT price_profiles_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE customers
  ADD CONSTRAINT customers_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE prospects
  ADD CONSTRAINT prospects_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE buildings
  ADD CONSTRAINT buildings_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE bids
  ADD CONSTRAINT bids_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE contracts
  ADD CONSTRAINT contracts_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE bid_templates
  ADD CONSTRAINT bid_templates_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE invoices
  ADD CONSTRAINT invoices_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE email_log
  ADD CONSTRAINT email_log_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE invoice_reminders
  ADD CONSTRAINT invoice_reminders_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE bids_followups
  ADD CONSTRAINT bids_followups_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE bid_share_tokens
  ADD CONSTRAINT bid_share_tokens_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE audit_log
  ADD CONSTRAINT audit_log_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE usage_events
  ADD CONSTRAINT usage_events_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE usage_rollups
  ADD CONSTRAINT usage_rollups_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE trial_events
  ADD CONSTRAINT trial_events_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE concierge_tickets
  ADD CONSTRAINT concierge_tickets_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE schedule_entries
  ADD CONSTRAINT schedule_entries_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE crews
  ADD CONSTRAINT crews_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE crew_members
  ADD CONSTRAINT crew_members_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE crew_membership_history
  ADD CONSTRAINT crew_membership_history_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE time_entries
  ADD CONSTRAINT time_entries_org_id_required CHECK (org_id IS NOT NULL);

-- dashboard_layouts uses `orgId: text('org_id').primaryKey()` (not .notNull()),
-- so the column is already effectively NOT NULL. The CHECK constraint
-- is technically redundant (PK columns can't be NULL in SQLite) but
-- we add it anyway for documentation + future-proofing (if the PK
-- constraint is ever dropped, the CHECK still protects us).
ALTER TABLE dashboard_layouts
  ADD CONSTRAINT dashboard_layouts_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE chat_sessions
  ADD CONSTRAINT chat_sessions_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE service_providers
  ADD CONSTRAINT service_providers_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE service_provider_audit_log
  ADD CONSTRAINT service_provider_audit_log_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE service_provider_invites
  ADD CONSTRAINT service_provider_invites_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE service_provider_clock_events
  ADD CONSTRAINT service_provider_clock_events_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE service_provider_notes
  ADD CONSTRAINT service_provider_notes_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE service_provider_photos
  ADD CONSTRAINT service_provider_photos_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE customer_portal_audit_log
  ADD CONSTRAINT customer_portal_audit_log_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE customer_invites
  ADD CONSTRAINT customer_invites_org_id_required CHECK (org_id IS NOT NULL);

ALTER TABLE customer_messages
  ADD CONSTRAINT customer_messages_org_id_required CHECK (org_id IS NOT NULL);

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

CREATE TABLE query_guard_audit (
  id TEXT PRIMARY KEY,
  file_path TEXT NOT NULL,             -- e.g. "app/src/routes/bids.ts"
  line_number INTEGER NOT NULL,
  query_type TEXT NOT NULL,            -- 'select' | 'update' | 'delete' | 'insert'
  table_name TEXT NOT NULL,
  guard_result TEXT NOT NULL,          -- 'pass' | 'fail'
  reason TEXT,                         -- why it failed (NULL on pass)
  created_at INTEGER NOT NULL
);

CREATE INDEX query_guard_audit_created_at_idx ON query_guard_audit(created_at);
CREATE INDEX query_guard_audit_guard_result_idx ON query_guard_audit(guard_result);

-- =========================================================================
-- Section 3: skipped tables (intentionally nullable — for the doc trail)
-- =========================================================================
--
-- `building_templates` — system templates (Office, Medical, School, etc.)
--   are available to all orgs and have NULL org_id by design. Per-org
--   templates (created via the "Save as template" flow) have a real
--   org_id. The CHECK constraint would break the system-template model,
--   so this table is intentionally skipped.
--
-- `stripe_events` — Stripe webhook events that come in before any org
--   context is established (e.g. the `customer.subscription.created`
--   event for a new signup flow) have NULL org_id by design. Test
--   webhooks from verify scripts also have NULL org_id (they're test
--   artifacts). The CHECK constraint would break the webhook
--   ingestion flow, so this table is intentionally skipped.
--
-- Both tables are NOT protected by the DB-level CHECK constraint. They
-- ARE still protected at the app layer: the CI guard (H4.4) flags any
-- raw query on these tables as a SOFT warn (logged to query_guard_audit
-- but does not fail the build). The app-layer guard is sufficient for
-- the data-model reasons stated above; the DB-level constraint is a
-- defense-in-depth that doesn't apply.
--
-- If a future requirement tightens this (e.g. "all stripe events MUST
-- have an org_id"), the fix is:
--   1. Backfill: assign the org_id based on the Stripe customer /
--      subscription / event payload.
--   2. Add the CHECK constraint via a follow-up migration.
-- That's a separate scope, not part of H4.
