-- A Contact is only reached by the Account: messaged, or invited to an event
-- on its calendar. It never signs in and does nothing itself, so everything
-- the roster kept for a Contact to act is dropped, and what the Account keeps
-- about its Contacts is named for them.
--
-- Dropped, rows and all: the attendance a Contact answered on its own page,
-- the Recipient Snapshot that page read, the invitations that opened it, the
-- links a Contact opened to tie its own LINE account, the Google account a
-- Contact signed in with, and the speaker columns of a memory's Episode,
-- which nothing reads now that an Account is one person's. No table holds a
-- foreign key to the dropped tables.
--
-- The Tasks an Account kept before ADR 0198 are dropped too: every one was
-- copied into Google Tasks, and a copied row records the Google task it
-- became. A row not yet copied stops the migration instead of being lost,
-- since the guard below cannot hold a 0 (ADR 0174 rehearses this against
-- every production database before release).
--
-- Renamed: the roster table, the table tying a Contact to a LINE Destination,
-- the entries of a Contact List, and their columns. A rename keeps every row,
-- and SQLite rewrites every foreign key that names a renamed table or column.
-- The Contacts table is then rebuilt under the same ids, without its Google
-- account and with its state check named for it. Dropping it deletes its rows
-- first, and that delete cascades to the tables that name a Contact with ON
-- DELETE CASCADE, so their rows are carried aside and put back. Foreign keys
-- are checked when the migration commits.
--
-- A Tool Grant that named the attendance tool loses it.
PRAGMA defer_foreign_keys=ON;
--> statement-breakpoint
DROP TABLE IF EXISTS `attendance`;
--> statement-breakpoint
DROP TABLE IF EXISTS `event_recipients`;
--> statement-breakpoint
DROP TABLE IF EXISTS `portal_invitations`;
--> statement-breakpoint
DROP TABLE IF EXISTS `member_link_tokens`;
--> statement-breakpoint
CREATE TABLE `guard_every_task_in_google` (`copied` integer NOT NULL CHECK (`copied` = 1));
--> statement-breakpoint
INSERT INTO `guard_every_task_in_google` (`copied`)
SELECT CASE WHEN EXISTS (SELECT 1 FROM `tasks` WHERE `google_task_id` IS NULL) THEN 0 ELSE 1 END;
--> statement-breakpoint
DROP TABLE `guard_every_task_in_google`;
--> statement-breakpoint
DROP TABLE IF EXISTS `tasks`;
--> statement-breakpoint
ALTER TABLE `memory_episodes` DROP COLUMN `member_identity`;
--> statement-breakpoint
ALTER TABLE `memory_episodes` DROP COLUMN `member_name`;
--> statement-breakpoint
ALTER TABLE `members` RENAME TO `contacts`;
--> statement-breakpoint
ALTER TABLE `member_line_destinations` RENAME TO `contact_line_destinations`;
--> statement-breakpoint
ALTER TABLE `contact_line_destinations` RENAME COLUMN `member_id` TO `contact_id`;
--> statement-breakpoint
ALTER TABLE `contact_list_members` RENAME TO `contact_list_entries`;
--> statement-breakpoint
CREATE TABLE `carry_contact_line_destinations` AS SELECT `contact_id`, `line_destination_id`, `created_at` FROM `contact_line_destinations`;
--> statement-breakpoint
CREATE TABLE `carry_contact_list_entries` AS SELECT `list_id`, `contact_id` FROM `contact_list_entries`;
--> statement-breakpoint
CREATE TABLE `carry_channel_handles` AS SELECT * FROM `channel_handles` WHERE `contact_id` IS NOT NULL;
--> statement-breakpoint
CREATE TABLE `contacts_next` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`state` text DEFAULT 'active' NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`tags` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `contacts_state_check` CHECK (`state` in ('active', 'inactive'))
);
--> statement-breakpoint
INSERT OR IGNORE INTO `contacts_next` (`id`, `organization_id`, `name`, `email`, `state`, `description`, `tags`, `created_at`, `updated_at`)
SELECT
	`id`,
	coalesce(`organization_id`, ''),
	coalesce(`name`, ''),
	coalesce(`email`, ''),
	CASE WHEN `state` IN ('active', 'inactive') THEN `state` ELSE 'active' END,
	coalesce(`description`, ''),
	coalesce(`tags`, '[]'),
	coalesce(`created_at`, `updated_at`, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	coalesce(`updated_at`, `created_at`, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM `contacts`
WHERE `id` IS NOT NULL;
--> statement-breakpoint
DROP TABLE `contacts`;
--> statement-breakpoint
ALTER TABLE `contacts_next` RENAME TO `contacts`;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `contacts_email_unique` ON `contacts` (`email`) WHERE `email` <> '';
--> statement-breakpoint
INSERT OR IGNORE INTO `contact_line_destinations` (`contact_id`, `line_destination_id`, `created_at`)
SELECT `contact_id`, `line_destination_id`, `created_at` FROM `carry_contact_line_destinations`
WHERE `contact_id` IN (SELECT `id` FROM `contacts`);
--> statement-breakpoint
INSERT OR IGNORE INTO `contact_list_entries` (`list_id`, `contact_id`)
SELECT `list_id`, `contact_id` FROM `carry_contact_list_entries`
WHERE `contact_id` IN (SELECT `id` FROM `contacts`);
--> statement-breakpoint
INSERT OR IGNORE INTO `channel_handles` SELECT * FROM `carry_channel_handles`
WHERE `contact_id` IN (SELECT `id` FROM `contacts`);
--> statement-breakpoint
DROP TABLE `carry_contact_line_destinations`;
--> statement-breakpoint
DROP TABLE `carry_contact_list_entries`;
--> statement-breakpoint
DROP TABLE `carry_channel_handles`;
--> statement-breakpoint
DELETE FROM `automation_tools` WHERE `tool` = 'query_attendance';
--> statement-breakpoint
DELETE FROM `access_token_tools` WHERE `tool` = 'query_attendance';
--> statement-breakpoint
-- A change a person made to a memory on 記憶 is recorded as theirs by the word the product uses.
UPDATE `memory_changes` SET `actor_kind` = 'person' WHERE `actor_kind` = 'member';
--> statement-breakpoint
-- A reminder Job queued before the roster was renamed may still carry the old key; nothing reads it.
UPDATE `jobs` SET `payload` = json_remove(`payload`, '$.memberId')
WHERE json_valid(`payload`) AND json_type(`payload`, '$.memberId') IS NOT NULL;
--> statement-breakpoint
PRAGMA defer_foreign_keys=OFF;
