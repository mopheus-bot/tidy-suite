-- Migration 0029: Stale-bid follow-up idempotency table (v0.12.23, week 12)
--
-- Adds `bids_followups` — a per-bid, per-day-bucket log that the stale-bid
-- cron uses to never duplicate a follow-up email. Without this table a re-run
-- within the same day would re-send the "day 3" nudge to every operator.
--
-- Cadence: 3, 7, 14 days after the bid was sent (and only for bids still in
-- 'sent' or 'viewed' state — won, lost, and draft bids are skipped). The
-- unique index on (bid_id, day_bucket) is the idempotency guard. Cron reads
-- "has day-3 been sent for bid X?" with one query and writes the row
-- atomically after the send completes.
--
-- Modeled on `invoice_reminders` (migration 0009) — same shape, same
-- idempotency pattern, same Resend free-tier awareness. Kept separate from
-- email_log (write-only audit log, per-org chronological) because follow-up
-- idempotency is a per-bid, per-bucket read pattern.

CREATE TABLE `bids_followups` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`bid_id` text NOT NULL,
	`day_bucket` text NOT NULL,
	`resend_message_id` text,
	`sent_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`bid_id`) REFERENCES `bids`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `bids_followups_bid_bucket_idx` ON `bids_followups` (`bid_id`,`day_bucket`);--> statement-breakpoint
CREATE INDEX `bids_followups_org_sent_idx` ON `bids_followups` (`org_id`,`sent_at`);--> statement-breakpoint
