-- Migration uses ALTER TABLE statements (no CREATE).
-- Idempotent: the runner script (scripts/idempotent-migrate.ts)
-- handles ALTER idempotency by catching "duplicate column name"
-- errors and treating them as success.

-- Path 3 of the multi-tenant email architecture (DESIGN.md §10a.5,
-- shipped 2026-08-10). Per-tenant Cloudflare: the operator grants Tidy
-- a scoped CF API token, Tidy auto-adds Resend's DNS records to the
-- operator's zone. Zero operator DNS work, zero copy-paste.
--
-- Three columns on `organizations`:
--
--   cf_api_token_encrypted — TEXT. AES-GCM-encrypted CF API token
--     (ciphertext format: base64(iv) + ":" + base64(ct)). The key is
--     in env TIDY_TENANT_SECRET_ENCRYPTION_KEY (32 bytes, base64). The
--     token scope is whatever the operator chose at creation; we
--     recommend `Zone:DNS:Edit` for one zone. NEVER logged in
--     plaintext. Decrypted only at request time inside
--     lib/cloudflare.ts when we need to make a CF API call.
--
--   cf_account_id — TEXT. The CF account id the verified token belongs
--     to. Populated when the token is first verified (GET /user).
--     Surfaced in the UI so the operator can confirm "yes, this is
--     my CF account, not someone else's."
--
--   cf_zone_id — TEXT. The CF zone id for the operator's sending
--     domain. Resolved when Path 3 connects: we look up the zone
--     by name (GET /zones?name=X) and cache the id here so we don't
--     re-look-up on every poll.
--
-- All three are nullable — most orgs will not use Path 3. Path 1
-- (manual DNS) and Path 2 (Tidy subdomain) work the same as before.
--
-- Hand-written 2026-08-10. See migrations/AGENTS.md for the journal
-- protocol — you must also edit meta/_journal.json to add idx 17.

ALTER TABLE organizations ADD COLUMN cf_api_token_encrypted TEXT;
ALTER TABLE organizations ADD COLUMN cf_account_id TEXT;
ALTER TABLE organizations ADD COLUMN cf_zone_id TEXT;
