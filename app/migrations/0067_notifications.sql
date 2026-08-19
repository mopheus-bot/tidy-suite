-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0067: notifications table (H9.1 — 2026-08-18)
--
-- Per DB-HARDEN.md §12 (H9 plan) + UI-UX-ROADMAP.md §9.2:
--   The notification center is the in-app inbox for the 11
--   trigger sources (per §9.4). Each event creates a row here.
--   The H3a activity log (per §3) is the admin's chronological
--   view; the notification center is the user's per-row inbox.
--
-- Why a separate table (not just usageEvents):
--   - usageEvents is org-scoped + admin-facing (the H3a
--     activity log). notifications are user-scoped + user-facing
--     (the notification center + the bell icon). Different
--     audiences + different queries.
--   - The notification has a `read_at` + `dismissed_at` per
--     user. usageEvents has no read/dismiss state — it's an
--     append-only audit log.
--   - The notification has an `action_url` + `icon` for the
--     in-app inbox. usageEvents has no UI surface (the H3a
--     activity log renders event pills generically).
--   - The notification is per-user, not per-org. usageEvents
--     is per-org (one event row per action, visible to all
--     admins in the org). notifications are 1:1 with the
--     recipient — the trigger source resolves the recipient
--     + creates 1 row per recipient.
--
-- Why NOT NULL on org_id (per §9.2):
--   - The notification is per-(user × org). The org_id is
--     denormalized from the user table for the cross-org
--     queries (e.g. "all notifications in this org's activity
--     feed") + the H5 Realtime publish helper (the OrgRealtimeDO
--     is keyed by org_id).
--   - The `user_unread_idx` (user_id, read_at) is the hot
--     path for the bell icon (unread count) + the notification
--     center's "unread only" filter.
--   - The `org_created_idx` (org_id, created_at) is the hot
--     path for the activity feed cross-reference.
--
-- The `related_entity_type` + `related_entity_id` columns are
-- the foreign key to the related entity (bid, customer, crew,
-- invoice, etc.). They're typed as TEXT (not FKs) because the
-- related entity can be in any table + the notification can
-- outlive the related entity (e.g. a notification about a
-- deleted customer — the label says "(deleted customer)" per
-- the H3a resolveTargetLabels pattern).
--
-- The `action_url` is the URL the operator navigates to when
-- they click the notification (e.g. /app/bids/:id for a
-- bid_signed notification). The trigger source computes the
-- URL from the (type, related_entity_type, related_entity_id)
-- triple — the H9.1 recordNotification() helper handles the
-- dispatch.
--
-- The `icon` is the heroicon name (e.g. 'check', 'x-circle',
-- 'envelope'). The v1 (H9.2) renders a small icon next to the
-- notification title. The icon names are a fixed enum in
-- lib/notifications.ts: NOTIFICATION_ICONS.
--
-- The `read_at` + `dismissed_at` are epoch ms (matching the
-- usageEvents pattern). NULL = unread / not dismissed. The
-- notification center's "unread only" filter is `read_at IS NULL`.
-- The "dismissed" UI affordance is a future H9.x polish (Q9.4).

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  icon TEXT,
  action_url TEXT,
  related_entity_type TEXT,
  related_entity_id TEXT,
  read_at INTEGER,
  dismissed_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES user(id) ON DELETE CASCADE
);

-- Per-user unread hot path (the bell icon's count + the
-- notification center's "unread only" filter).
CREATE INDEX IF NOT EXISTS notifications_user_unread_idx ON notifications(user_id, read_at);

-- Per-org chronological hot path (the activity feed
-- cross-reference + the "all notifications" filter).
CREATE INDEX IF NOT EXISTS notifications_org_created_idx ON notifications(org_id, created_at);
