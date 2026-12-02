-- Seed schedule_entries + crew membership for Optimize testing
-- (Task #5 follow-up, 2026-08-20)
--
-- Setup steps:
--   1. Add Morgan + a collaborator to the existing 'Debug Crew' as crew_members
--      (the bot is the owner/leader; Morgan + a collaborator are crew_members)
--   2. Keep all schedule_entries with crewUserId = operator@example.com
--      (the operator is the new crew lead picked up from the dispatch board)
--   3. Schedule 4 entries for tomorrow (2026-08-21 17:00-19:30 UTC)
--      across 4 well-separated buildings in the bot's org
--
-- Idempotency: uses INSERT OR IGNORE via unique IDs per row.
-- (D1 rejects BEGIN TRANSACTION from --file=; each statement
-- below is atomic on its own + D1's --file= ingest is one roundtrip.)

-- 1. Add keepers as crew_members of the existing Debug Crew
-- (Debug Crew id: 22222222222222222222222222222222)
-- Existing user_ids: operator@ = 33333333333333333333333333333333
--                    the collaborator = 44444444444444444444444444444444
--                    tidy-test-account = 00000000000000000000000000000000
INSERT OR IGNORE INTO crew_members (id, org_id, crew_id, user_id, role, joined_at)
VALUES
  ('cm_morgan_debug_001', '11111111111111111111111111111111', '22222222222222222222222222222222', '33333333333333333333333333333333', 'lead', 1700000000000),
  ('cm_prav_debug_001',   '11111111111111111111111111111111', '22222222222222222222222222222222', '44444444444444444444444444444444',   'member', 1700000000000),
  ('cm_bot_debug_001',    '11111111111111111111111111111111', '22222222222222222222222222222222', '00000000000000000000000000000000',    'lead', 1700000000000);

-- 2. Create the schedule_entries — 4 jobs for tomorrow 2026-08-21
--    across the NYC metro area (the Optimize button will have
--    real distance + drive-time math to chew on).
--    The bot's the demo org id: 11111111111111111111111111111111.
--    times in unix ms (D1 stores integer epoch ms).
--    4 entries with crewUserId = the operator (PyZvLn...) so the dispatch
--    board treats her as the assigned crew lead.
--    Start 2026-08-21 13:00 UTC, each 90 min apart.
INSERT OR IGNORE INTO schedule_entries
  (id, org_id, building_id, crew_user_id, crew_id, start_at, end_at, status, notes, created_at, updated_at)
VALUES
  -- 13:00 UTC 2026-08-21 → 1787317200000 ms: 200 Pine St New York NY 10005 (financial district)
  ('se_demo_001', '11111111111111111111111111111111', '55555555555555555555555555555555', '33333333333333333333333333333333', '22222222222222222222222222222222', 1787317200000, 1787320800000, 'scheduled', 'Optimize demo · job 1', 1787213115000, 1787213115000),
  -- 14:30 UTC 2026-08-21 → 1787322600000 ms: 1500 Broadway New York NY 10036 (Times Square)
  ('se_demo_002', '11111111111111111111111111111111', '66666666666666666666666666666666', '33333333333333333333333333333333', '22222222222222222222222222222222', 1787322600000, 1787326200000, 'scheduled', 'Optimize demo · job 2', 1787213115000, 1787213115000),
  -- 16:00 UTC 2026-08-21 → 1787328000000 ms: 90 5th Ave Brooklyn NY 11217
  ('se_demo_003', '11111111111111111111111111111111', '77777777777777777777777777777777', '33333333333333333333333333333333', '22222222222222222222222222222222', 1787328000000, 1787331600000, 'scheduled', 'Optimize demo · job 3', 1787213115000, 1787213115000),
  -- 17:30 UTC 2026-08-21 → 1787333400000 ms: 100 Lincoln Pl New York NY 10027 (Harlem)
  ('se_demo_004', '11111111111111111111111111111111', '88888888888888888888888888888888', '33333333333333333333333333333333', '22222222222222222222222222222222', 1787333400000, 1787337000000, 'scheduled', 'Optimize demo · job 4', 1787213115000, 1787213115000);
