-- Migration 0030: Chat sessions for the Bid Generator (PR 3, 2026-08-13)
--
-- The "Build with chat" entry point in the Bid Generator walks the
-- operator through 11 questions one at a time, building a bid draft.
-- This table is the per-session state container so the operator can
-- close the tab mid-chat and resume from where they left off.
--
-- PR 3 ships the programmatic (no-LLM) mode: each question has a
-- fixed input shape (text / number / select / radio / multi-select),
-- deterministic. PR 4 will add the LLM mode (same session table,
-- different answer extraction). The `mode` column is in the table
-- from day one so we don't need a migration when PR 4 ships.
--
-- Why a separate table instead of just `bids.intakeChatJson`:
--   - The chat is a state machine with 11 steps; we want partial
--     state resumable even before a bid is created (the operator
--     hasn't committed to a bid yet on step 1).
--   - One operator can have multiple in-flight chats; the unique
--     active-session invariant is per-org-per-user, not per-bid.
--   - The bid row is created on step 11 (the "Review" step) and
--     `created_bid_id` is set then. Steps 1-10 leave it null.
--
-- Why `answers_json` is a single TEXT column with JSON inside:
--   - The 11 questions have heterogeneous answer types (string,
--     number, array of strings, etc.). A column-per-question
--     schema is rigid and requires a migration every time we add
--     a question. JSON is the canonical answer store.
--   - SQLite has no native JSON type; TEXT + a validation layer
--     on read is the standard pattern. Same as
--     `bids.show_sub_categories` (migration 0026).

CREATE TABLE `chat_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`user_id` text NOT NULL,
	`current_step` integer NOT NULL DEFAULT 0,
	`mode` text NOT NULL DEFAULT 'programmatic',
	`answers_json` text NOT NULL DEFAULT '{}',
	`created_bid_id` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_bid_id`) REFERENCES `bids`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `chat_sessions_org_user_idx` ON `chat_sessions` (`org_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `chat_sessions_org_updated_idx` ON `chat_sessions` (`org_id`,`updated_at`);
