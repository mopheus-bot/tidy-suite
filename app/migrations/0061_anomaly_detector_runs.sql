-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0061: anomaly_detector_runs table (H6.1 — 2026-08-17)
--
-- Per DB-HARDEN.md §6.6 (H6.1 spec — Audit log anomaly detector + nightly cron wire):
--   The H6 audit needs automated evidence. The CI guard (H4.4) + the
--   trigger guards (H4.2 + H4.5) are the static defenses. The
--   anomaly detector is the dynamic defense: it scans the audit log
--   + usage event data nightly for 3 specific patterns (same-actor-many-orgs,
--   same-IP-many-orgs, failed cross-org access). The runs table is
--   the audit trail of "the detector ran on date X, found N findings,
--   did/did not email the user."
--
-- Why a separate runs table (not just the audit log + the email):
--   - The detector runs DAILY. The audit log has 1 row per user action
--     (~10K-100K/day on a busy org). Mixing detector runs with user
--     actions would be noisy.
--   - The detector run is a SYSTEM action, not a USER action. The
--     detector doesn't have a user_id (no human in the loop until
--     an anomaly is found).
--   - The runs table is a SYSTEM-LEVEL table (no orgId column). It
--     sits alongside `query_guard_audit` (migration 0058) as one of
--     the 2 system-level security audit tables.
--
-- Schema:
--   id: nanoid (matches the rest of the schema)
--   started_at: epoch ms when the detector started
--   finished_at: epoch ms when the detector finished (for the "how long does it take" metric)
--   window_hours: the lookback window (24 for the daily cron, configurable
--                 for ad-hoc backfills via the --days CLI flag)
--   findings_count: denormalized count of findings (for fast "show me runs
--                   with anomalies" queries on the future ops dashboard)
--   email_sent: 0/1 boolean (whether the detector fired the security email
--               on this run). 1 means the user got an email about this run.
--   email_recipient: who got the email (the tidy-test-account@proton.me inbox per
--                    the the authoring agent brand spec). NULL if no email was sent.
--   findings_json: JSON array of AnomalyFinding objects (the structured findings).
--                  Kept as JSON (not normalized into a separate
--                  anomaly_detector_findings table) because the findings are
--                  an artifact of the run, not queryable state.
--   error: NULL on success, error message on failure. Lets us see when the
--          detector itself broke (vs. when it just found no anomalies).
--   created_at: epoch ms (the standard audit timestamp; the same as
--               started_at for most runs, but kept separate for the rare
--               case where a manual backfill run takes a long time to
--               pre-process).
--
-- Indexes:
--   1. started_at_idx — "show me recent runs" hot path on the future ops dashboard.
--   2. findings_count_idx — "show me runs that found anomalies" hot path.
--                          Partial-index style: WHERE findings_count > 0.
--                          SQLite supports partial indexes; this is the
--                          standard "find the interesting runs" pattern.

CREATE TABLE IF NOT EXISTS anomaly_detector_runs (
  id TEXT PRIMARY KEY,
  started_at INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  window_hours INTEGER NOT NULL,
  findings_count INTEGER NOT NULL DEFAULT 0,
  email_sent INTEGER NOT NULL DEFAULT 0,
  email_recipient TEXT,
  findings_json TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);

CREATE INDEX IF NOT EXISTS anomaly_detector_runs_started_at_idx ON anomaly_detector_runs(started_at);

CREATE INDEX IF NOT EXISTS anomaly_detector_runs_findings_count_idx ON anomaly_detector_runs(findings_count) WHERE findings_count > 0;
