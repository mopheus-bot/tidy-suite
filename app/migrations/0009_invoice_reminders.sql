-- Migration 0009: Late-invoice reminder idempotency table (v0.8, week 10)
--
-- Adds `invoice_reminders` — a per-invoice, per-day-bucket log that the
-- late-invoice cron uses to never duplicate a reminder email. The cron
-- fires daily at 14:00 UTC (see wrangler.toml [triggers] and src/cron.ts);
-- without this table a re-run within the same day would re-send the
-- "1 day past due" email to every overdue customer.
--
-- Cadence: 1, 7, 30, 60 days past due. The unique index on
-- (invoice_id, day_bucket) is the idempotency guard. Cron reads
-- "has day-7 been sent for invoice X?" with one query and writes the
-- row atomically after the Resend send succeeds.
--
-- Kept separate from email_log (which is a write-only audit log of every
-- email sent) because reminder idempotency is a different read pattern
-- (per-invoice, per-bucket) than email_log is designed for (per-org,
-- chronological).

CREATE TABLE `invoice_reminders` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`invoice_id` text NOT NULL,
	`day_bucket` text NOT NULL,
	`resend_message_id` text,
	`sent_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `invoice_reminders_invoice_bucket_idx` ON `invoice_reminders` (`invoice_id`,`day_bucket`);--> statement-breakpoint
CREATE INDEX `invoice_reminders_org_sent_idx` ON `invoice_reminders` (`org_id`,`sent_at`);--> statement-breakpoint
