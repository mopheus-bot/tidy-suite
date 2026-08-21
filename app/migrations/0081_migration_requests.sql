-- v4.1 PR-C (PRICING-V4.md §10, locked 2026-08-21):
-- Add the `migration_requests` table for the free-migration carousel
-- form. One row per migration request submitted via the pricing
-- page ("I'm switching from [tool]" + email). The operator-facing
-- flow is:
--   1. Pricing page renders the carousel with a form
--   2. Form POSTs to /api/migration-request with
--      { currentTool, email }
--   3. Route validates + writes a row here + emails the TidySuite team
--   4. TidySuite team processes the migration manually + adds the
--      tool to the importer library (the "organic learning loop"
--      from PRICING-V4.md §10)
--
-- Fields:
--   id              — synthetic ULID, our PK
--   current_tool    — the competitor the operator is switching from
--                      (one of: bookingkoala, service-autopilot,
--                      maid-central, housecall-pro, jobber, maidly,
--                      google-calendar, other). Stored as the stable
--                      string ID, NOT the display name, so future
--                      renames don't break the audit trail.
--   email           — the operator's contact email (validated via
--                      the route's email regex). NOT stored as a
--                      reference to the user table — migration
--                      requests can come from prospects who haven't
--                      signed up yet.
--   status          — 'pending' | 'in_progress' | 'completed'
--                      (the operator-facing CRM states). Defaults
--                      to 'pending'.
--   notes           — free-form text the TidySuite team uses for
--                      tracking notes (e.g. "exported 247 customers
--                      via Maid Central's CSV export, scheduled
--                      import for 2026-08-25"). NULL on insert;
--                      updated by the TidySuite team via the CRM.
--   created_at      — when the form was submitted (epoch ms)
--   updated_at      — when the status / notes last changed
--
-- Indexes:
--   migration_requests_status_idx    — the TidySuite team's CRM queue
--                                      filter ("show pending")
--   migration_requests_tool_idx     — the per-tool demand signal
--                                      ("which tools are operators
--                                      switching from most?")
--   migration_requests_email_idx   — the dedup-on-resubmit query
--                                      ("same email + same tool
--                                      submitted twice in 24h")

CREATE TABLE IF NOT EXISTS migration_requests (
  id              TEXT PRIMARY KEY,
  current_tool    TEXT NOT NULL CHECK (current_tool IN (
    'bookingkoala', 'service-autopilot', 'maid-central',
    'housecall-pro', 'jobber', 'maidly', 'google-calendar', 'other'
  )),
  email           TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'completed')),
  notes           TEXT,
  created_at      INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  updated_at      INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);

CREATE INDEX IF NOT EXISTS migration_requests_status_idx
  ON migration_requests(status, created_at);

CREATE INDEX IF NOT EXISTS migration_requests_tool_idx
  ON migration_requests(current_tool);

CREATE INDEX IF NOT EXISTS migration_requests_email_idx
  ON migration_requests(email, created_at);
