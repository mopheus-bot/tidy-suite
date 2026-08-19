-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0059: org_id NOT NULL trigger guards for UPDATE (H4.5 — 2026-08-17)
--
-- Per DB-HARDEN.md §4.7 (H4.5 — close the guard's blind spots):
--   The H4.2 migration (0058_org_id_not_null_check.sql) added 36
--   BEFORE INSERT triggers that reject any INSERT with a NULL org_id.
--   The H4.5 closeout adds the matching BEFORE UPDATE triggers — if
--   a buggy UPDATE, manual SQL execution, or migration script sets
--   `org_id = NULL` on an existing row, the trigger rejects it.
--
-- -------------------------------------------------------------------------
-- Why TRIGGERS, not CHECK CONSTRAINTS:
--   D1's SQLite dialect does NOT support `ALTER TABLE ... ADD CONSTRAINT`.
--   SQLite's ALTER TABLE only supports RENAME, RENAME COLUMN, ADD COLUMN,
--   and DROP COLUMN — no ADD CONSTRAINT form. The H4.2 spec hit this
--   gap on the first deploy attempt 2026-08-17 01:31 EDT. The trigger
--   approach is the standard SQLite workaround (see 0058 for the full
--   discussion). This migration follows the same pattern.
--
-- -------------------------------------------------------------------------
-- Trigger design:
--   The trigger fires BEFORE UPDATE. The WHEN clause is
--   `NEW.org_id IS NULL` — same as the INSERT trigger. We don't
--   compare to OLD.org_id because no legitimate UPDATE sets org_id
--   to NULL: if an UPDATE statement includes `org_id = NULL` in its
--   SET clause, that's a bug, full stop. The cost is ~10us per
--   UPDATE (the trigger fires for every UPDATE, but the WHEN
--   clause rejects quickly for the common case where org_id is
--   unchanged).
--
--   The trigger name is `<table>_org_id_required_update` so a
--   future agent can drop or inspect it via DROP TRIGGER /
--   sqlite_master.
--
-- -------------------------------------------------------------------------
-- Pre-deploy audit (2026-08-17):
--   The 36 tables in 0058 are unchanged. The same skip-list applies
--   (building_templates + stripe_events are intentionally NULL by
--   design and don't get the trigger).
--
--   Cost estimate: ~10us per UPDATE. The H4.2 audit measured ~5K
--   UPDATEs/day in normal operation, so the total trigger overhead
--   is ~50ms/day of compute. Negligible.
--
-- =========================================================================
-- Section 1: 36 BEFORE UPDATE triggers (one per org-scoped table)
-- =========================================================================

CREATE TRIGGER IF NOT EXISTS members_org_id_required_update
BEFORE UPDATE ON members
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for members');
END;

CREATE TRIGGER IF NOT EXISTS permission_grants_org_id_required_update
BEFORE UPDATE ON permission_grants
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for permission_grants');
END;

CREATE TRIGGER IF NOT EXISTS org_invites_org_id_required_update
BEFORE UPDATE ON org_invites
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for org_invites');
END;

CREATE TRIGGER IF NOT EXISTS price_profiles_org_id_required_update
BEFORE UPDATE ON price_profiles
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for price_profiles');
END;

CREATE TRIGGER IF NOT EXISTS customers_org_id_required_update
BEFORE UPDATE ON customers
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for customers');
END;

CREATE TRIGGER IF NOT EXISTS prospects_org_id_required_update
BEFORE UPDATE ON prospects
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for prospects');
END;

CREATE TRIGGER IF NOT EXISTS buildings_org_id_required_update
BEFORE UPDATE ON buildings
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for buildings');
END;

CREATE TRIGGER IF NOT EXISTS bids_org_id_required_update
BEFORE UPDATE ON bids
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for bids');
END;

CREATE TRIGGER IF NOT EXISTS contracts_org_id_required_update
BEFORE UPDATE ON contracts
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for contracts');
END;

CREATE TRIGGER IF NOT EXISTS bid_templates_org_id_required_update
BEFORE UPDATE ON bid_templates
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for bid_templates');
END;

CREATE TRIGGER IF NOT EXISTS invoices_org_id_required_update
BEFORE UPDATE ON invoices
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for invoices');
END;

CREATE TRIGGER IF NOT EXISTS email_log_org_id_required_update
BEFORE UPDATE ON email_log
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for email_log');
END;

CREATE TRIGGER IF NOT EXISTS invoice_reminders_org_id_required_update
BEFORE UPDATE ON invoice_reminders
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for invoice_reminders');
END;

CREATE TRIGGER IF NOT EXISTS bids_followups_org_id_required_update
BEFORE UPDATE ON bids_followups
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for bids_followups');
END;

CREATE TRIGGER IF NOT EXISTS bid_share_tokens_org_id_required_update
BEFORE UPDATE ON bid_share_tokens
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for bid_share_tokens');
END;

CREATE TRIGGER IF NOT EXISTS audit_log_org_id_required_update
BEFORE UPDATE ON audit_log
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for audit_log');
END;

CREATE TRIGGER IF NOT EXISTS usage_events_org_id_required_update
BEFORE UPDATE ON usage_events
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for usage_events');
END;

CREATE TRIGGER IF NOT EXISTS usage_rollups_org_id_required_update
BEFORE UPDATE ON usage_rollups
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for usage_rollups');
END;

CREATE TRIGGER IF NOT EXISTS trial_events_org_id_required_update
BEFORE UPDATE ON trial_events
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for trial_events');
END;

CREATE TRIGGER IF NOT EXISTS concierge_tickets_org_id_required_update
BEFORE UPDATE ON concierge_tickets
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for concierge_tickets');
END;

CREATE TRIGGER IF NOT EXISTS schedule_entries_org_id_required_update
BEFORE UPDATE ON schedule_entries
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for schedule_entries');
END;

CREATE TRIGGER IF NOT EXISTS crews_org_id_required_update
BEFORE UPDATE ON crews
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for crews');
END;

CREATE TRIGGER IF NOT EXISTS crew_members_org_id_required_update
BEFORE UPDATE ON crew_members
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for crew_members');
END;

CREATE TRIGGER IF NOT EXISTS crew_membership_history_org_id_required_update
BEFORE UPDATE ON crew_membership_history
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for crew_membership_history');
END;

CREATE TRIGGER IF NOT EXISTS time_entries_org_id_required_update
BEFORE UPDATE ON time_entries
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for time_entries');
END;

CREATE TRIGGER IF NOT EXISTS dashboard_layouts_org_id_required_update
BEFORE UPDATE ON dashboard_layouts
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for dashboard_layouts');
END;

CREATE TRIGGER IF NOT EXISTS chat_sessions_org_id_required_update
BEFORE UPDATE ON chat_sessions
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for chat_sessions');
END;

CREATE TRIGGER IF NOT EXISTS service_providers_org_id_required_update
BEFORE UPDATE ON service_providers
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for service_providers');
END;

CREATE TRIGGER IF NOT EXISTS service_provider_audit_log_org_id_required_update
BEFORE UPDATE ON service_provider_audit_log
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for service_provider_audit_log');
END;

CREATE TRIGGER IF NOT EXISTS service_provider_invites_org_id_required_update
BEFORE UPDATE ON service_provider_invites
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for service_provider_invites');
END;

CREATE TRIGGER IF NOT EXISTS service_provider_clock_events_org_id_required_update
BEFORE UPDATE ON service_provider_clock_events
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for service_provider_clock_events');
END;

CREATE TRIGGER IF NOT EXISTS service_provider_notes_org_id_required_update
BEFORE UPDATE ON service_provider_notes
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for service_provider_notes');
END;

CREATE TRIGGER IF NOT EXISTS service_provider_photos_org_id_required_update
BEFORE UPDATE ON service_provider_photos
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for service_provider_photos');
END;

CREATE TRIGGER IF NOT EXISTS customer_portal_audit_log_org_id_required_update
BEFORE UPDATE ON customer_portal_audit_log
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for customer_portal_audit_log');
END;

CREATE TRIGGER IF NOT EXISTS customer_invites_org_id_required_update
BEFORE UPDATE ON customer_invites
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for customer_invites');
END;

CREATE TRIGGER IF NOT EXISTS customer_messages_org_id_required_update
BEFORE UPDATE ON customer_messages
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for customer_messages');
END;
