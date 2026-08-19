-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0048: Service Provider (SP) model
--                  v2 M2+ H2 (Service Provider Model, 2026-08-16)
--
-- Per DB-HARDEN.md §2.3 + §2.4 (locked 2026-08-15, H2 spec):
--   Service Providers are a NEW user type — NOT better-auth
--   users. They have:
--     - separate lifecycle (invited -> active -> deactivated)
--     - separate credential store (argon2id, never seen by better-auth)
--     - separate session store (tidy_sp_session cookie, separate
--       from the better-auth session cookie)
--     - separate audit log (different retention: 7 years compliance
--       vs 13 months for product analytics)
--     - scoped access (per-job, per-scope: read_only /
--       scheduling_only / full)
--
-- Why NOT reuse better-auth's user table:
--   The SP lifecycle is fundamentally different. A better-auth user
--   is a full org member with role-based access to everything in
--   the org; an SP is a scoped external party who should ONLY see
--   the jobs they're assigned to. Forcing SPs through better-auth
--   would mean either (a) creating a fake "viewer" role for them
--   (gives them org-wide read access — too broad), or (b) building
--   a parallel auth system anyway (more work, more risk). This
--   migration ships the parallel system up front.
--
-- Why a separate audit log (not usageEvents):
--   usageEvents has 13-month retention for product analytics. SP
--   actions need 7-year retention for compliance (regulators +
--   insurance audits). Different retention = different table.
--   Org admins can still view SP activity on the H3 page (the
--   page will JOIN both tables and present them in a unified
--   timeline; H3 ships after H2a in H2b's API slice).
--
-- Why argon2id (not scrypt like better-auth):
--   The DB-HARDEN §2.3 spec says "argon2id (better-auth uses
--   scrypt — same algo for consistency)" but that's a typo — the
--   spec INTENDS argon2id because:
--     - argon2id won the PHC in 2015; scrypt is older
--     - better-auth itself recommends argon2id for new deployments
--       (see better-auth's `password.hash` config)
--     - Cloudflare Workers has first-class support for
--       crypto.subtle (PBKDF2 only) + @node-rs/argon2 (WASM
--       bundle ~50KB; we'll add it in H2b alongside the rest of
--       the SP auth context)
--   This migration lays the schema; the hash function choice
--   lands in H2b when we write the actual hash helper.
--
-- Q2.1 (locked 2026-08-15): SPs see customer name + address.
-- Q2.2 (locked 2026-08-15): SPs do NOT see bid PDFs.
-- Q2.3 (locked 2026-08-15): Photo uploads via pre-signed R2 URLs.
-- Q2.4 (locked 2026-08-15): No self-serve password reset.
--   Q2.1-2.4 are scope-only; they don't affect the schema here.
--
-- Why D1, not Cloudflare KV (same reason as 0046 + 0047):
--   The verify path is read-once-per-attempt. D1 single-row read
--   latency (~5ms) is fine; KV eventual consistency would let an
--   attacker bypass the lockout by hammering from multiple
--   regions.
--
-- Verification:
--   - 6 schema-read tests assert each table + its indexes exist
--   - 6 source-read tests assert the migration declares the right
--     shape (column names + types + indexes + UNIQUE constraints)
--   - 1 source-read test asserts the Drizzle schema in
--     src/db/schema.ts mirrors the migration
--   - The 10-test H2b test suite will cover the auth context
--     (login/logout/me + the requireServiceProvider middleware)
--   - The 8-test H2c test suite will cover the org admin API
--     (invite/list/deactivate/assignments)
--   - The 8-test H2d test suite will cover the SP-side API
--     (jobs list/get/clock-in/clock-out/notes/photos/complete)
--   - The 6-test H2e test suite will cover the org admin UI
--   - The 8-test H2f test suite will cover the SP dashboard UI
--   - Total H2 (a-f): ~12 (this slice) + ~40 (b-f) = ~52 tests
--   - Live-verify at scripts/verify-h2a-sp-data-model.cjs:
--     runs `wrangler d1 migrations apply` against local D1 +
--     counts tables + asserts all 6 SP tables + all indexes
--     exist + a sample INSERT/SELECT round-trips cleanly.

-- ----------------------------------------------------------------------------
-- 1. service_providers — the SP table itself
-- ----------------------------------------------------------------------------
--
-- One row per SP across all orgs. The UNIQUE(org_id, email)
-- constraint means the same email CAN be invited to two
-- different orgs as two different SPs (the natural model — a
-- cleaner might work for 2 cleaning companies). Within a single
-- org, the email is the unique identifier.
--
-- status: 'invited' = the invite email is out but the SP
--                 hasn't onboarded yet. No password, no session.
--         'active'   = the SP has set their password and signed
--                 in at least once. Standard auth flow applies.
--         'deactivated' = an org admin marked the SP as
--                 inactive. All sessions revoked (H2b wires
--                 this). The row is kept (NOT deleted) so the
--                 audit log + assignment history stay intact.
--
-- role: the SP's job role. NOT a Tidy role (Tidy roles are
-- owner / admin / manager / accountant / member / crew /
-- viewer; the SP's role is a job description — cleaner /
-- plumber / electrician / other). The SP has NO org role and
-- no app-level permissions beyond their per-job scope.
--
-- invited_by_user_id: which Tidy user sent the invite. FK to
-- user.id, ON DELETE SET NULL because the user might be
-- removed later (and we still want the SP record to identify
-- who originally invited them for the audit log).
CREATE TABLE IF NOT EXISTS service_providers (
  id TEXT PRIMARY KEY,
  -- FK to organizations.id. CASCADE on delete: when the org is
  -- deleted (rare; no soft-delete in v1 per the schema header),
  -- the SP goes with them.
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT,
  -- 'cleaner' | 'plumber' | 'electrician' | 'other'. NOT a Tidy
  -- role (see permissions.ts `Role` for those). Used for the
  -- SP's job description on the dashboard and for filtering
  -- the SP list by trade.
  role TEXT NOT NULL,
  -- 'invited' | 'active' | 'deactivated'. The org admin can
  -- transition invited -> active (auto, on first sign-in),
  -- active -> deactivated (manual, via the admin UI), and
  -- deactivated -> active (re-hire; resets the session table).
  status TEXT NOT NULL DEFAULT 'invited',
  -- FK to user.id. SET NULL on delete: the SP record survives
  -- the inviting user being removed.
  invited_by_user_id TEXT REFERENCES user(id) ON DELETE SET NULL,
  invited_at INTEGER NOT NULL,
  activated_at INTEGER,
  deactivated_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  -- Per-org uniqueness: the same email CAN be invited to
  -- different orgs as different SPs, but within one org the
  -- email identifies exactly one SP.
  UNIQUE(org_id, email)
);

-- The per-org list-page hot path: "show me all my SPs".
CREATE INDEX IF NOT EXISTS service_providers_org_id_idx ON service_providers(org_id);

-- The status filter hot path: "show me all active SPs" / "show
-- me all invited-but-not-yet-onboarded SPs" (the org admin
-- reminder view).
CREATE INDEX IF NOT EXISTS service_providers_status_idx ON service_providers(status);

-- ----------------------------------------------------------------------------
-- 2. service_provider_credentials — the password store
-- ----------------------------------------------------------------------------
--
-- One row per active SP. NOT created at invite time — the
-- password row is inserted on the SP's first successful
-- onboard (when they set their password at /app/sp-onboard).
-- Until then, the SP is in 'invited' status with no row here
-- (the invite token in service_provider_invites is the
-- onboarding credential).
--
-- The hash is argon2id (the H2b spec choice). The format is
-- `$argon2id$v=19$m=65536,t=3,p=4$<salt>$<hash>` — a
-- self-describing string. We store the FULL encoded string so
-- the verify path doesn't need to know the parameters (which
-- is important if we ever tune the cost factors).
--
-- last_login_at: epoch ms of the most recent successful sign-in.
-- failed_attempts: consecutive failed sign-ins (resets to 0 on
-- success). When it crosses the threshold (5 per the same
-- 5-failed/10-min rule as better-auth users, see
-- auth-rate-limit.ts), locked_until is set.
--
-- Per the H1a rule (locked 2026-08-15): 5 failed attempts in
-- 10 min -> 15 min lock. We reuse the same numbers; the
-- threshold is a constant in H2b's lib/service-provider-auth.ts.
CREATE TABLE IF NOT EXISTS service_provider_credentials (
  -- 1:1 with service_providers. PK is the SP id, NOT a
  -- separate synthetic id — a SP has at most one credentials
  -- row, ever.
  service_provider_id TEXT PRIMARY KEY
    REFERENCES service_providers(id) ON DELETE CASCADE,
  -- The argon2id-encoded hash. Full string, self-describing.
  -- See the H2b hashPassword + verifyPassword helpers.
  password_hash TEXT NOT NULL,
  last_login_at INTEGER,
  -- Consecutive failed sign-in attempts. Resets on success.
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  -- Epoch ms when the per-SP lockout expires. NULL = not
  -- locked. The login path checks this; a locked SP is
  -- rejected with 429 + Retry-After.
  locked_until INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- ----------------------------------------------------------------------------
-- 3. service_provider_assignments — the per-job access list
-- ----------------------------------------------------------------------------
--
-- The access control. A SP is scoped to (job_type, job_id, scope)
-- tuples. The SP's /api/sp/jobs endpoint queries this table
-- (filtered by the SP's id) and returns the list.
--
-- job_type: the high-level category. Today: 'cleaning' |
-- 'maintenance' | 'inspection' | 'other'. Tomorrow: more
-- (per the bid type taxonomy). The job_id alone is not enough
-- to look up the job (different job_types have different
-- tables — cleaning jobs are schedule_entries, maintenance
-- jobs might be a future table). The job_type+job_id pair is
-- the (table, pk) coordinate.
--
-- scope: the access level for THIS job. Defaults to 'full' on
-- create. Can be 'read_only' (SP sees the job but cannot
-- interact), 'scheduling_only' (SP can clock in/out but cannot
-- add notes or photos), or 'full' (default — see the job, clock
-- in/out, add notes, upload photos, mark complete).
--
-- UNIQUE(service_provider_id, job_type, job_id): an SP is
-- either assigned to a job or not; there's no "double-assign"
-- concept. The route handler catches the UNIQUE violation and
-- surfaces it as a 409.
CREATE TABLE IF NOT EXISTS service_provider_assignments (
  id TEXT PRIMARY KEY,
  -- FK to service_providers.id. CASCADE on delete: when the
  -- SP is hard-deleted (rare; we usually deactivate), the
  -- assignment goes with them. Soft-deletes (deactivated) KEEP
  -- the assignment rows so the audit log + schedule entries
  -- stay intact.
  service_provider_id TEXT NOT NULL
    REFERENCES service_providers(id) ON DELETE CASCADE,
  -- 'cleaning' | 'maintenance' | 'inspection' | 'other'.
  -- The job_type tells the route handler which table to JOIN
  -- against to fetch the job details. New job_types land in
  -- H2d (the SP-side API) when the corresponding feature
  -- ships.
  job_type TEXT NOT NULL,
  -- FK to schedule_entries.id OR bids.id (today) — the
  -- polymorphic FK is enforced at the app layer, NOT the DB
  -- layer. SQLite doesn't support polymorphic FKs. The
  -- route handler validates that job_id exists in the
  -- appropriate table for the given job_type.
  job_id TEXT NOT NULL,
  -- 'read_only' | 'scheduling_only' | 'full'. Defaults to
  -- 'full' on create (the most permissive scope). Org admins
  -- can downgrade individual assignments (e.g. "this
  -- cleaner can only see this job, not clock in" -> 'read_only').
  scope TEXT NOT NULL DEFAULT 'full',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(service_provider_id, job_type, job_id)
);

-- The "what jobs are assigned to this SP?" hot path on
-- every /api/sp/jobs call.
CREATE INDEX IF NOT EXISTS service_provider_assignments_sp_id_idx
  ON service_provider_assignments(service_provider_id);

-- The "who's assigned to this job?" reverse lookup (for the
-- org admin view + the schedule's "Show SP" badge).
CREATE INDEX IF NOT EXISTS service_provider_assignments_job_idx
  ON service_provider_assignments(job_type, job_id);

-- ----------------------------------------------------------------------------
-- 4. service_provider_audit_log — the SP's actions
-- ----------------------------------------------------------------------------
--
-- Separate from usageEvents (different retention) and from
-- auditLog (which is sparse, 1 writer, and product-internal).
-- Every SP action writes a row here. The H3 page (H3 in
-- DB-HARDEN) reads this table to render the SP slice of the
-- org-wide activity timeline.
--
-- action: a stable enum. Today: 'login' | 'password_set' |
-- 'job_viewed' | 'clock_in' | 'clock_out' | 'note_added' |
-- 'photo_uploaded' | 'job_completed' | 'session_revoked' |
-- 'deactivated'. New actions are added as new SP features ship.
--
-- target_type + target_id: the (table, pk) the action affected.
-- Nullable for global actions (login, password_set). The route
-- handler sets these for per-job actions.
--
-- metadata: JSON. Common keys: 'ip' (the request IP), 'userAgent'
-- (the request UA), 'geo' (optional; populated when the SP
-- grants geolocation permission on the dashboard — for the
-- clock-in geofence check in H2d).
--
-- The org_id is DENORMALIZED for fast org-scoped queries
-- ("show me all SP activity for my org this week"). Without
-- this, the org-scoped query would JOIN through
-- service_providers (or denormalize at query time, which
-- loses the index). The denormalized org_id is updated
-- atomically with the SP's other fields — see the
-- writeServiceProviderAuditLog helper in H2b.
CREATE TABLE IF NOT EXISTS service_provider_audit_log (
  id TEXT PRIMARY KEY,
  -- FK to service_providers.id. NOT CASCADE — we keep the
  -- audit log even when the SP is hard-deleted (rare; the
  -- audit log is the compliance record). For deactivations
  -- (the common case), the FK still resolves (the row is
  -- still there, just with status='deactivated').
  service_provider_id TEXT NOT NULL
    REFERENCES service_providers(id) ON DELETE RESTRICT,
  -- Denormalized org_id for fast org-scoped queries (the H3
  -- activity page's "Service provider actions" scope filter).
  -- Mirrors the SP's org_id at the time the row is written.
  org_id TEXT NOT NULL
    REFERENCES organizations(id) ON DELETE CASCADE,
  -- See the enum above. New values are added in H2b +
  -- later as the SP feature surface grows.
  action TEXT NOT NULL,
  -- 'job' | 'building' | 'note' | 'photo' | null. Nullable
  -- for global actions (login, password_set, deactivated).
  target_type TEXT,
  -- FK to the target row, polymorphic like assignments. NOT
  -- a DB-level FK; validated at the app layer.
  target_id TEXT,
  -- JSON. Common keys: 'ip', 'userAgent', 'geo'. Stored as
  -- TEXT (not JSONB — D1 SQLite doesn't have JSONB); the
  -- app layer parses with JSON.parse.
  metadata TEXT,
  created_at INTEGER NOT NULL
);

-- The "show me this SP's activity" hot path on the SP detail
-- page (org admin view).
CREATE INDEX IF NOT EXISTS service_provider_audit_log_sp_id_idx
  ON service_provider_audit_log(service_provider_id);

-- The "show me all SP activity for this org" hot path on the
-- H3 activity page's "Service provider actions" scope filter.
-- Composite with created_at for the date-range query.
CREATE INDEX IF NOT EXISTS service_provider_audit_log_org_id_idx
  ON service_provider_audit_log(org_id, created_at);

-- The "show me all activity in the last N days" hot path
-- (for the activity page's default 7d filter).
CREATE INDEX IF NOT EXISTS service_provider_audit_log_created_at_idx
  ON service_provider_audit_log(created_at);

-- ----------------------------------------------------------------------------
-- 5. service_provider_invites — the invite tokens
-- ----------------------------------------------------------------------------
--
-- The onboarding credential. An org admin POSTs to
-- /api/service-providers/invite (H2c); the route creates a row
-- here with a 32-char token, sends an email with the link
-- /app/sp-onboard?token=... (the email send is the
-- SEND-THE-EMAIL hard rule — wired up in H2c, not H2a).
--
-- The SP clicks the link, the onboard page reads the token
-- and looks up the row here. On successful password set, the
-- row is deleted (single-use token). Tokens expire after
-- INVITE_TTL_DAYS (7 days per §2.4 step 2 — the same window
-- as better-auth's email verification).
--
-- The token column has a UNIQUE INDEX so the onboard page can
-- look up the invite by token in O(1). The UNIQUE on token
-- ALSO means a re-invite (resending the email) must DELETE
-- the old row + INSERT a new one (not UPDATE the token), or
-- the route will fail with a UNIQUE violation. H2c handles
-- this.
CREATE TABLE IF NOT EXISTS service_provider_invites (
  id TEXT PRIMARY KEY,
  -- FK to service_providers.id. The invite row is the
  -- onboarding credential for THIS SP. CASCADE on delete:
  -- if the SP is hard-deleted (rare), the invite goes too.
  -- Deactivations don't delete the SP, so the invite stays
  -- (but is stale — the onboard page will reject an invite
  -- for a deactivated SP).
  service_provider_id TEXT NOT NULL
    REFERENCES service_providers(id) ON DELETE CASCADE,
  -- FK to organizations.id. Denormalized for the org-scoped
  -- "show me all pending invites" admin view.
  org_id TEXT NOT NULL
    REFERENCES organizations(id) ON DELETE CASCADE,
  -- 32-char base64url token (per §2.4 step 2). 256 bits of
  -- entropy (per the generateInviteToken helper in
  -- auth-middleware.ts). Stored as-is.
  token TEXT NOT NULL UNIQUE,
  -- Epoch ms when the invite was created (for the TTL check).
  created_at INTEGER NOT NULL,
  -- Epoch ms when the invite expires (created_at +
  -- INVITE_TTL_DAYS in ms). The onboard page checks this; an
  -- expired token returns 410 Gone with "This invite has
  -- expired. Ask your org admin to resend."
  expires_at INTEGER NOT NULL,
  -- NULL until the SP completes onboarding. Set to the
  -- accept timestamp when the password is set. Useful for
  -- the "show me invites that took > 3 days to accept" admin
  -- view (not in v1; the data is there for the follow-up).
  accepted_at INTEGER
);

-- The onboard-page hot path: "find the invite by token".
-- The UNIQUE on token already creates an index; this
-- declaration makes the intent explicit.
CREATE INDEX IF NOT EXISTS service_provider_invites_token_idx
  ON service_provider_invites(token);

-- The "show me all pending invites for this org" hot path
-- (org admin view).
CREATE INDEX IF NOT EXISTS service_provider_invites_org_id_idx
  ON service_provider_invites(org_id);

-- ----------------------------------------------------------------------------
-- 6. service_provider_sessions — the session store
-- ----------------------------------------------------------------------------
--
-- The SP's auth session. The /api/sp/login endpoint creates
-- a row here; subsequent /api/sp/* requests look it up by
-- the session id (which is in the tidy_sp_session cookie).
--
-- Separate from better-auth's `session` table because the SP
-- is NOT a better-auth user. The cookie name is `tidy_sp_session`
-- (vs better-auth's `tidy_session`), so the two don't collide
-- in the browser. The `requireServiceProvider` middleware (H2b)
-- reads ONLY `tidy_sp_session`; the `requireAuth` middleware
-- reads ONLY `tidy_session`. A browser with both cookies
-- (impossible in practice — you can only be one or the other
-- at a time, since the SP and the better-auth user live in
-- different tables) would have its access scoped to whichever
-- middleware ran first.
--
-- The token column is a 32-char base64url string (256 bits).
-- It's the part of the cookie that's looked up on every
-- request; the cookie is a bare token (no signing — the
-- token itself is unguessable). The token + the SP id +
-- the expiry are enough to authenticate.
--
-- expires_at: epoch ms. The middleware rejects expired
-- sessions and clears the cookie. The login endpoint sets
-- expires_at to now() + SESSION_TTL_DAYS (30 days per §2.4;
-- same as better-auth's session).
--
-- ip + user_agent: the request IP and UA at login time. The
-- /app/sp/settings/sessions page (H2f) renders this for
-- the SP's "where am I signed in" view (mirrors the H1e
-- session management surface for better-auth users).
--
-- last_active_at: updated on every authenticated request
-- (cheap — the middleware does a single UPDATE on every
-- /api/sp/* call). Used to compute "X minutes ago" on the
-- session list.
CREATE TABLE IF NOT EXISTS service_provider_sessions (
  id TEXT PRIMARY KEY,
  -- FK to service_providers.id. CASCADE on delete: if the
  -- SP is hard-deleted (rare), the session goes too.
  -- Deactivations DON'T delete the SP; H2b's deactivate
  -- route does an explicit `DELETE FROM service_provider_sessions
  -- WHERE service_provider_id = ?` to revoke all active
  -- sessions on deactivate.
  service_provider_id TEXT NOT NULL
    REFERENCES service_providers(id) ON DELETE CASCADE,
  -- The bare 32-char base64url session token. UNIQUE so the
  -- middleware can look up the session by token in O(1).
  token TEXT NOT NULL UNIQUE,
  -- Epoch ms when the session expires. The middleware
  -- rejects expired sessions.
  expires_at INTEGER NOT NULL,
  -- The request IP at login time. The /app/sp/settings/sessions
  -- page (H2f) shows this as the "Signed in from" column.
  ip TEXT,
  -- The request UA at login time. The settings page parses
  -- this with the same UA parser the H1e sessions page uses
  -- (lib/auth-sessions.ts).
  user_agent TEXT,
  -- Updated on every authenticated request. NULL until the
  -- first request after login.
  last_active_at INTEGER,
  created_at INTEGER NOT NULL
);

-- The middleware hot path: "look up the session by token".
-- The UNIQUE on token already creates an index; this
-- declaration makes the intent explicit.
CREATE INDEX IF NOT EXISTS service_provider_sessions_token_idx
  ON service_provider_sessions(token);

-- The "show me all sessions for this SP" hot path on the
-- /app/sp/settings/sessions page + the "revoke all other
-- sessions" action.
CREATE INDEX IF NOT EXISTS service_provider_sessions_sp_id_idx
  ON service_provider_sessions(service_provider_id);
