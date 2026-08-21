-- v4.1 PR-B (PRICING-V4.md §11.4, locked 2026-08-21):
-- Add the `stripe_metered_events` table for Stripe metered billing of
-- the $1.99/seat overage rate (the only thing that scales the bill
-- after v4 — volume caps are retired for every paid tier, the user
-- count is the billing lever).
--
-- One row per seat-add or seat-remove event. Stripe aggregates these
-- at billing-cycle end via the `usage` field on a metered
-- subscription item (see `lib/stripe-metered.ts`). The D1 row is the
-- SOURCE OF TRUTH — Stripe just aggregates what we report.
--
-- Fields:
--   id              — synthetic ULID, our PK
--   orgId           — org the seat belongs to (FK)
--   stripeSubscriptionItemId — the Stripe metered item this event
--                              belongs to (si_...). Set when the
--                              metered item is created on
--                              customer.subscription.created; events
--                              queued before the item exists are
--                              caught up when the webhook fires.
--   type            — 'seat_add' (default 1) or 'seat_remove' (default 1)
--   quantity        — usually 1; future polish could batch adds
--   idempotencyKey  — unique key per logical event. For team-invite
--                     accept, the key is `seat-add:{orgId}:{memberId}`
--                     so a retried webhook never double-counts.
--   timestamp       — epoch ms when the event fired (the audit trail).
--                    Used by `getCurrentMeteredUsage(orgId, from, to)`
--                    to sum the quantity in a billing cycle.
--   appliedAt       — when Stripe confirmed the event on the
--                     upcoming invoice (null until the invoice
--                     webhook fires). Used by the reconciliation
--                     flow to mark "Stripe saw this."
--   stripeInvoiceId — the invoice the event was applied to (set on
--                     invoice.created / invoice.paid webhooks).
--
-- Indexes:
--   stripe_metered_events_org_idx          — the per-org usage query
--                                            (lib/stripe-metered.ts ::
--                                            getCurrentMeteredUsage)
--   stripe_metered_events_org_idem_idx     — UNIQUE(orgId, idempotencyKey)
--                                            so retried inserts fail fast
--                                            (idempotency guard)
--   stripe_metered_events_applied_idx      — the per-invoice
--                                            reconciliation query
--                                            (webhook handler reads
--                                            by stripeInvoiceId)

CREATE TABLE IF NOT EXISTS stripe_metered_events (
  id                          TEXT PRIMARY KEY,
  org_id                      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  stripe_subscription_item_id TEXT,
  type                        TEXT NOT NULL CHECK (type IN ('seat_add', 'seat_remove')),
  quantity                    INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
  idempotency_key             TEXT NOT NULL,
  timestamp                   INTEGER NOT NULL,
  applied_at                  INTEGER,
  stripe_invoice_id           TEXT,
  created_at                  INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);

CREATE INDEX IF NOT EXISTS stripe_metered_events_org_idx
  ON stripe_metered_events(org_id, timestamp);

CREATE UNIQUE INDEX IF NOT EXISTS stripe_metered_events_org_idem_idx
  ON stripe_metered_events(org_id, idempotency_key);

CREATE INDEX IF NOT EXISTS stripe_metered_events_applied_idx
  ON stripe_metered_events(stripe_invoice_id);
