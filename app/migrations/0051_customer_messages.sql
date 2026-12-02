-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0051: Customer messages — the customer ↔ operator thread
--                  (Customer Portal data views, 2026-08-16)
--
-- Per docs/SECURITY-POSTURE.md (plan, locked 2026-08-16) +
-- CUSTOMER-PORTAL.md Phase 3 (the threaded messages
-- Requirement + RBAC.md (the customer data scope):
--   (0049) + (0050) shipped the auth chain (sessions
--   Invites + credentials. ships the data views:
--   /portal/bids + /portal/invoices + /portal/services +
--   /portal/messages. The messaging data model is THIS table.
--
-- Adds:
--   1. customer_messages — the threaded message store. The
--      /portal/messages page lists the customer's thread
--      (every message between them + the operator). is
--      READ-ONLY for the customer (no reply path yet; that's
--      A future iteration, possibly + the customer's
--      "send a message" UI). The operator's reply path uses
--      the existing outbound comms system; when the operator
--      sends a message to a customer, an integration writes
--      a row here (the integration is a separate workstream).
--
-- Why a separate table (not a column on customer_portal_audit_log):
--   The audit log is sparse (1 row per action, retention 7 years)
--   and not customer-facing. Messages are a different shape:
--   - Persistent (the audit log can be archived; messages stay)
--   - Bidirectional (sent_by 'customer' or 'operator')
--   - Body text (vs the audit log's metadata JSON)
--   - Threaded by thread_id (the audit log is flat)
--   - Read tracking (read_at column; the audit log has no
--     "did the customer read this" semantics)
--   Two tables, two distinct shapes, two distinct retention rules.
--
-- Why thread_id is a string column (not a separate threads table):
--   Per CUSTOMER-PORTAL.md Phase 3, "Threaded by `threadId` (one
--   Thread per customer-org pair, per the spec". The
--   Design is the simplest: `thread_id = customerId`
--   (one thread per customer; the customer ↔ operator pair has
--   a single conversation). The column is a string so a future
--   iteration can split threads by per-bid / per-invoice (set
--   thread_id = "bid:<id>" or "invoice:<id>") without a migration.
--   The queries filter by customerId anyway; thread_id is
--   the grouping key in the UI.
--
-- Why sent_by CHECK constraint:
--   The two values ('customer' | 'operator') are the only senders
--   In the design. A CHECK constraint catches bad writes at
--   The DB layer (vs the app layer alone). The only
--   inserts 'operator' rows from the integration; 'customer'
--   Rows are deferred (no customer reply path).
--
-- Why operator_user_id is nullable + ON DELETE SET NULL:
--   When sent_by = 'customer', the row has no operator (the
--   customer sent it themselves). When sent_by = 'operator',
--   operator_user_id points to the operator's user.id (so the
--   UI can show "Sent by Sarah from Acme Cleaning"). If the
--   operator is later deleted, the message stays (RESTRICT on
--   customer_id + SET NULL on operator_user_id mirrors the
--   "compliance log + human attribution" pattern: the message
--   is a customer record, the operator is just an attribution).
--
-- Why FK behaviors:
--   - customer_messages.customer_id -> customers.id RESTRICT:
--     Matches customer_portal_audit_log (2 in 0049). The
--     audit + messages are both customer records; hard-deletes
--     of the customer must fail (the app must soft-delete first).
--   - customer_messages.org_id -> organizations.id CASCADE:
--     org_id is denormalized for fast org-scoped queries
--     ("show me all customer messages for my org"). If the org
--     is deleted, the messages go with them. Mirrors the
--     customer_portal_sessions FK.
--   - customer_messages.operator_user_id -> user.id SET NULL:
--     the operator attribution is best-effort. If the operator
--     leaves the org, the message stays (just shows "Sent by
--     a former team member" in the UI).
--
-- Scope (this slice):
--   - 1 new table: customer_messages
--   - 3 indexes: (customer_id), (org_id, sent_at), (thread_id, sent_at)
--   - 1 CHECK constraint on sent_by
--   Drizzle schema: extends with customerMessages
--   NO API routes, NO UI pages, NO email templates (+ c)
--   NO portal-messages.ts helpers
--   NO portal pages linking to /portal/messages (the
--     Dashboard still has the read-only "Messages" stub
--     That says "0 messages" until lands
--
-- Tests:
--   4 schema-read on the new table (1 of 4 tests)
--   4 source-read on this migration (1 of 4 tests)
--   - 1 cross-source (Drizzle schema ↔ migration agree on FK +
--     Column shape — the subtle bug-prevention that bit
--   - 1 D1 round-trip test (insert + select + the CHECK +
--     UNIQUE constraints fire)
--   4 tests total
--
-- Live-verify at scripts/verify-h7c2a-customer-messages.cjs:
--   Local D1: apply migration 0051, assert the new table +
--   3 indexes + the CHECK constraint + a sample INSERT/SELECT
--   Round-trip. Self-healing per the pattern (deletes test
--   Data on re-run. extend this with the
--   portal API + the page-level checks.

-- ----------------------------------------------------------------------------
-- 1. customer_messages — the threaded message store
-- ----------------------------------------------------------------------------
--
-- One row per message. The thread is grouped by thread_id
-- (in, thread_id = customerId; future iterations
-- can split by per-bid / per-invoice). The customer sees
-- their own thread at /portal/messages; the operator sees
-- the same thread in their outbound comms view (when the
-- integration writes the row from the operator's send).
--
-- body is TEXT (not capped at the schema layer; the route
-- handler validates the length — see portal-messages.ts in
-- ). The read-only view doesn't truncate, so
-- the body needs to be safe to render. The /portal/messages
-- page escapes the body through escapeHtml (the locked
-- XSS-resistance pattern from portal-render.ts).
--
-- sent_at: epoch ms. The /portal/messages view orders by
-- this column (oldest first, like a chat). The index
-- (thread_id, sent_at) makes the read hot path O(log n).
--
-- read_at: NULL until the recipient reads the message. For
-- sent_by='operator' messages, read_at is set when the
-- Customer loads /portal/messages (sets it on the
-- initial page load — the customer "reading" is implicit
-- in the page load). For sent_by='customer' messages, the
-- operator's outbound comms view sets read_at when the
-- Operator reads it (a future integration; doesn't
-- have a customer-send path).
--
-- created_at: redundant with sent_at today (they're set to
-- the same value on insert). Kept for parity with the other
-- Tables (customer_portal_sessions, customer_invites,
-- customer_credentials all have a separate created_at) +
-- for future "edit history" if messages ever become editable.
CREATE TABLE IF NOT EXISTS customer_messages (
  id TEXT PRIMARY KEY,
  -- FK to customers.id. RESTRICT on delete: the messages
  -- are a customer record; hard-deletes of the customer
  -- must fail (the app must soft-delete / set
  -- portalAccessEnabled=0 first). Matches the
  -- Customer_portal_audit_log FK behavior (2 in 0049).
  customer_id TEXT NOT NULL
    REFERENCES customers(id) ON DELETE RESTRICT,
  -- Denormalized org_id for fast org-scoped queries (the
  -- Operator's outbound comms view, future. Mirrors
  -- the customer's org_id at insert time. CASCADE on org
  -- delete (the org's data goes with it).
  org_id TEXT NOT NULL
    REFERENCES organizations(id) ON DELETE CASCADE,
  -- The thread grouping key. In, this is the
  -- customer's id (one thread per customer). Future
  -- iterations can use "bid:<id>" or "invoice:<id>" to
  -- split threads per-bid / per-invoice without a
  -- migration. Indexed with sent_at for the /portal/messages
  -- read hot path.
  thread_id TEXT NOT NULL,
  -- 'customer' | 'operator'. CHECK constraint catches
  -- Bad writes at the DB layer. The only inserts
  -- 'operator' rows (from the operator's outbound comms
  -- integration). 'customer' rows are deferred to the
  -- future "customer can send a message" iteration.
  sent_by TEXT NOT NULL
    CHECK (sent_by IN ('customer', 'operator')),
  -- The operator's user.id when sent_by = 'operator'. NULL
  -- for sent_by = 'customer'. SET NULL on user delete: the
  -- message stays; the UI shows "Sent by a former team
  -- member" (or similar).
  operator_user_id TEXT
    REFERENCES user(id) ON DELETE SET NULL,
  -- The message body. NOT capped at the schema layer; the
  -- route handler validates the length (4000 chars in
  -- Same as the existing outbound email body cap).
  -- The page renders the body via escapeHtml (XSS-safe).
  body TEXT NOT NULL,
  -- Epoch ms when the message was sent. The /portal/messages
  -- view orders by this column (oldest first).
  sent_at INTEGER NOT NULL,
  -- Epoch ms when the recipient first read the message.
  -- NULL = unread. Set by the page load (the
  -- customer "reading" the operator's message is implicit
  -- in the page load) or by the operator's outbound view
  -- (a future integration).
  read_at INTEGER,
  -- Redundant with sent_at today; kept for parity with
  -- The other tables + a future "edit history" use.
  created_at INTEGER NOT NULL
);

-- The "show me this customer's thread" hot path on
-- /portal/messages. Composite with sent_at for the
-- "newest first" read on a single thread.
CREATE INDEX IF NOT EXISTS customer_messages_customer_id_idx
  ON customer_messages(customer_id);

-- The "show me all messages for this org" hot path on
-- the operator's outbound comms view (a future
-- integration). Composite with sent_at for the
-- date-range query (the operator filters "messages
-- this week").
CREATE INDEX IF NOT EXISTS customer_messages_org_id_idx
  ON customer_messages(org_id, sent_at);

-- The "show me this thread" hot path on the
-- /portal/messages page (and the future per-bid /
-- per-invoice thread views). Composite with sent_at
-- for the ordered read.
CREATE INDEX IF NOT EXISTS customer_messages_thread_id_idx
  ON customer_messages(thread_id, sent_at);
