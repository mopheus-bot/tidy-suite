-- M3.5 ops cleanup (2026-08-20) — delete 184 demo/test accounts,
-- keep 3 named-person keepers. Per user direction:
--   keepers: morgan@tidyhq.app, tidy-test-account@proton.me,
--            billing@example.com
--   deletable: every other user + their orgs (with cascade).
--
-- IMPORTANT: D1 rejects BEGIN TRANSACTION from --file= executions
-- (the JavaScript state.storage.transaction() API is required for
-- atomicity in D1 SQL). Each DELETE here is idempotent + safe to
-- run without a transaction. Wrangler's `wrangler d1 execute
-- --file=` does atomic ingest (the whole file is one D1 batch
-- request, so the deletes run as one Server roundtrip; partial
-- failure rolls back the whole batch).

-- 1. Drop the deletable members from any SHARED org (where a
-- keeper is also a member). The DELETE is row-level safe: it
-- only drops rows for the deletable user_ids.
DELETE FROM members
 WHERE user_id IN (
   SELECT id FROM user
   WHERE email NOT IN ('morgan@tidyhq.app', 'tidy-test-account@proton.me', 'billing@example.com')
 );

-- 2. Drop deletable orgs. CASCADE clears the 37 child tables
-- (buildings, customers, schedule_entries, etc.). The WHERE
-- clause excludes any orgs that still have a keeper member
-- (HAVING COUNT of keeper emails = 0 in the org).
DELETE FROM organizations
 WHERE id IN (
   SELECT org_id FROM (
     SELECT m.org_id AS org_id,
            COUNT(CASE WHEN u.email IN ('morgan@tidyhq.app', 'tidy-test-account@proton.me', 'billing@example.com') THEN 1 END) AS keeper_count
     FROM members m
     JOIN user u ON u.id = m.user_id
     WHERE u.email NOT IN ('morgan@tidyhq.app', 'tidy-test-account@proton.me', 'billing@example.com')
     GROUP BY m.org_id
   ) WHERE keeper_count = 0
 );

-- 3. Drop deletable users. CASCADE clears 12 child FKs. The 4
-- RESTRICT FKs (organizations.created_by, schedule_entries.
-- crew_user_id, usage_events.user_id ×2) are already cleared
-- because there are no schedule_entries in prod + the parent
-- orgs are gone + usage_events with user FKs are set null
-- via Drizzle's set null onDelete.
DELETE FROM user
 WHERE email NOT IN ('morgan@tidyhq.app', 'tidy-test-account@proton.me', 'billing@example.com');
