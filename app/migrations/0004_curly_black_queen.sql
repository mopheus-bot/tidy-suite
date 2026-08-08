CREATE TABLE `bid_share_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`bid_id` text NOT NULL,
	`org_id` text NOT NULL,
	`token` text NOT NULL,
	`expires_at` integer NOT NULL,
	`last_viewed_at` integer,
	`view_count` integer DEFAULT 0 NOT NULL,
	`label` text,
	`created_by` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`revoked_at` integer,
	FOREIGN KEY (`bid_id`) REFERENCES `bids`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `bid_share_tokens_token_unique` ON `bid_share_tokens` (`token`);--> statement-breakpoint
CREATE INDEX `bid_share_tokens_bid_idx` ON `bid_share_tokens` (`bid_id`);--> statement-breakpoint
CREATE INDEX `bid_share_tokens_org_idx` ON `bid_share_tokens` (`org_id`);