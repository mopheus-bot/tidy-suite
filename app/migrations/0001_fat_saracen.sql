ALTER TABLE `buildings` ADD `org_id` text NOT NULL REFERENCES organizations(id);--> statement-breakpoint
CREATE INDEX `buildings_org_idx` ON `buildings` (`org_id`);