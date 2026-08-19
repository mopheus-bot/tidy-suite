-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0040: contracts (v2 M1 PR4, 2026-08-15)
--
-- Per V2-M1.md §5.3 (locked 2026-08-14):
--   The contracts entity. A "contract" is created when a bid is
--   marked 'won' (auto-create via convertProspectToCustomer) or
--   manually from the Contracts page. The contracts table is the
--   source of truth for start/end dates, renewal flags, and the
--   line-items snapshot (the bid's line items at the moment of
--   contract creation; subsequent bid edits do NOT change the
--   contract's snapshot).
--
-- Q5.1: start_date defaults to now() (set by createContractFromWonBid)
-- Q5.2: end_date defaults to NULL (open-ended; user sets later)
-- Q5.3: renewal bid shows in the Bids list as status='draft' with a
--        "Renewal of: [Contract name]" eyebrow
-- Q5.5: source_contract_id tracks the lineage:
--        - bids.source_contract_id: the renewal bid → original contract
--        - contracts.source_contract_id: the new contract → old contract
--          (set when a renewal is won, points at the old contract)
--
-- === Schema ===
--
-- CREATE TABLE IF NOT EXISTS contracts
--   - id: text PK (generateId())
--   - org_id: FK → organizations.id (cascade delete)
--   - customer_id: FK → customers.id (cascade delete) — every
--     contract belongs to a customer
--   - source_bid_id: nullable FK → bids.id (set null on bid
--     delete) — the bid that won and birthed this contract.
--     NULL for manually-created contracts (no source bid).
--   - source_contract_id: nullable FK → contracts.id (set null on
--     contract delete) — for renewals, the NEW contract points
--     at the OLD one. The chain: old contract → renewal bid → new
--     contract. The renewal bid has bids.source_contract_id set
--     to the OLD contract; when the renewal bid wins, the new
--     contract has contracts.source_contract_id set to the OLD
--     contract too.
--   - name: text NOT NULL — the contract's display name. Defaults
--     to the source bid's title at creation; user can edit.
--   - start_date: integer (epoch ms), nullable. Set to now() on
--     auto-create (Q5.1). The user can edit in the contract
--     detail popup.
--   - end_date: integer (epoch ms), nullable. NULL = open-ended
--     (Q5.2). When set, drives the "Expiring in 30d" stat.
--   - renewal_flag: integer (0|1) NOT NULL DEFAULT 0 — 1 if the
--     contract should be renewed when it expires. Shown as a
--     toggle in the contract detail popup. Drives a future
--     "renewals due" workflow (out of scope for v2 M1; the flag
--     just surfaces in the UI for now).
--   - auto_renew: integer (0|1) NOT NULL DEFAULT 0 — 1 if the
--     renewal is automatic (no manual approval). Only valid
--     when renewal_flag = 1. The actual auto-renewal is v2 M2+.
--   - status: text enum NOT NULL DEFAULT 'active'
--       'active'    — the default; the contract is in force
--       'expiring'  — COMPUTED on read (end_date < now+30d AND
--                     status='active'). NOT stored as a DB value
--                     per V2-M1 §5.3. The page queries the
--                     "Expiring in 30d" group as
--                       WHERE end_date IS NOT NULL
--                         AND end_date < (now+30d*86400000)
--                         AND status = 'active'
--       'expired'   — past end_date; user can re-open or close
--       'renewed'   — replaced by a renewal contract; the
--                     renewal contract points at this one via
--                     source_contract_id
--       'cancelled' — operator cancelled
--   - line_items: text (JSON-encoded array of the source bid's
--     bid_line_items at the moment of creation). NOT a
--     reference — a frozen snapshot. Schema: the same columns
--     as bid_line_items (description, task, sqft, hoursX100,
--     rateCentsPerHour, totalCents, sortOrder, count, freq).
--     The snapshot uses the same row format; if the bid line
--     items format changes post-PR, the snapshot stays valid
--     (it's a frozen copy).
--   - notes: text (freeform)
--   - created_at, updated_at: integer (epoch ms)
--
-- Indexes:
--   - idx_contracts_org_status: (org_id, status) — the per-org
--     per-status list (the contracts page)
--   - idx_contracts_customer: (customer_id) — the per-customer
--     contracts widget (PR4.3)
--   - idx_contracts_end_date: (org_id, end_date) — the
--     "Expiring in 30d" stat query
--
-- No data migration. The migration is structural only.
-- Existing won bids do NOT auto-create contracts; that's a
-- one-time backfill that the v2 M1 PR4.4 helper does when the
-- operator opens a customer's contract widget for the first
-- time (or via a future "backfill won bids" admin action).

CREATE TABLE IF NOT EXISTS contracts (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  source_bid_id TEXT REFERENCES bids(id) ON DELETE SET NULL,
  -- The renewal lineage: a renewal contract points at the
  -- ORIGINAL contract it replaced. The full chain is
  -- old contract → renewal bid (bids.source_contract_id) → new
  -- contract (this column). NULL for original (non-renewal)
  -- contracts. Added in this migration (was originally split
  -- into 0042; folded back into 0040 to keep the contracts
  -- table definition atomic). Migration 0042 adds the
  -- counterpart column on bids.
  source_contract_id TEXT REFERENCES contracts(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  start_date INTEGER,
  end_date INTEGER,
  renewal_flag INTEGER NOT NULL DEFAULT 0,
  auto_renew INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'expiring', 'expired', 'renewed', 'cancelled')),
  line_items TEXT,
  notes TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);
CREATE INDEX IF NOT EXISTS idx_contracts_org_status ON contracts (org_id, status);
CREATE INDEX IF NOT EXISTS idx_contracts_customer ON contracts (customer_id);
CREATE INDEX IF NOT EXISTS idx_contracts_end_date ON contracts (org_id, end_date);
CREATE INDEX IF NOT EXISTS idx_contracts_source_contract ON contracts (source_contract_id);
