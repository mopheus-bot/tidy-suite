CREATE TABLE `concierge_tickets` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`user_id` text NOT NULL,
	`subject` text NOT NULL,
	`body` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`resolved_by` text,
	`resolved_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`resolved_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `concierge_tickets_org_status_idx` ON `concierge_tickets` (`org_id`,`status`);--> statement-breakpoint
CREATE TABLE `lead_list_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`job_titles` text NOT NULL,
	`industries` text NOT NULL,
	`states` text NOT NULL,
	`employee_min` integer,
	`employee_max` integer,
	`lead_count` integer DEFAULT 0 NOT NULL,
	`skipped_existing` integer DEFAULT 0 NOT NULL,
	`pushed` integer DEFAULT 0 NOT NULL,
	`csv_path` text,
	`notes` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `lead_list_runs_created_idx` ON `lead_list_runs` (`created_at`);--> statement-breakpoint
CREATE TABLE `trial_events` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`type` text NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `trial_events_org_created_idx` ON `trial_events` (`org_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `usage_events` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`user_id` text NOT NULL,
	`type` text NOT NULL,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `usage_events_org_created_idx` ON `usage_events` (`org_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `usage_events_org_type_idx` ON `usage_events` (`org_id`,`type`);--> statement-breakpoint
CREATE TABLE `usage_rollups` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`date` text NOT NULL,
	`counts` text NOT NULL,
	`active_users` text NOT NULL,
	`health_score` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `usage_rollups_org_date_idx` ON `usage_rollups` (`org_id`,`date`);--> statement-breakpoint
ALTER TABLE `organizations` ADD `tier` text DEFAULT 'free' NOT NULL;--> statement-breakpoint
ALTER TABLE `organizations` ADD `trial_ends_at` integer;--> statement-breakpoint
ALTER TABLE `organizations` ADD `trial_converted_at` integer;--> statement-breakpoint
ALTER TABLE `organizations` ADD `converted_by_user_id` text REFERENCES user(id);--> statement-breakpoint
ALTER TABLE `organizations` ADD `hubspot_contact_id` text;--> statement-breakpoint
ALTER TABLE `organizations` ADD `hubspot_deal_id` text;