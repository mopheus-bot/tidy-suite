-- Migration uses ALTER TABLE statements (no CREATE).
-- Idempotent: the runner script (scripts/idempotent-migrate.ts)
-- handles ALTER idempotency by catching "duplicate column name"
-- errors and treating them as success.

ALTER TABLE `bid_line_items` ADD `sqft` integer DEFAULT 0 NOT NULL;