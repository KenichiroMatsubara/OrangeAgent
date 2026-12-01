-- The Account database names Contacts as the product does. Every table,
-- column, index, and constraint that still carried the roster's former name
-- is renamed, and the values that recorded it are rewritten.
--
-- A rename keeps each row and its rowid, and SQLite rewrites every foreign key
-- that names a renamed table or column. The one name a rename cannot reach is
-- the state check's, written inside the Contacts table, so that table is
-- rebuilt under the same ids. Dropping it deletes its rows first, and that
-- delete cascades to every table that holds a Contact's id with ON DELETE
-- CASCADE, so their rows are carried aside and put back. Event Recipients
-- name a Contact with no action on delete, and are checked, with every other
-- foreign key, only when the migration commits.
PRAGMA defer_foreign_keys=ON;
--> statement-breakpoint
ALTER TABLE `members` RENAME TO `contacts`;
--> statement-breakpoint
ALTER TABLE `member_link_tokens` RENAME TO `contact_link_tokens`;
--> statement-breakpoint
ALTER TABLE `contact_link_tokens` RENAME COLUMN `member_id` TO `contact_id`;
--> statement-breakpoint
ALTER TABLE `member_line_destinations` RENAME TO `contact_line_destinations`;
--> statement-breakpoint
ALTER TABLE `contact_line_destinations` RENAME COLUMN `member_id` TO `contact_id`;
--> statement-breakpoint
ALTER TABLE `contact_list_members` RENAME TO `contact_list_entries`;
--> statement-breakpoint
ALTER TABLE `event_recipients` RENAME COLUMN `member_id` TO `contact_id`;
--> statement-breakpoint
ALTER TABLE `attendance` RENAME COLUMN `member_id` TO `contact_id`;
--> statement-breakpoint
ALTER TABLE `portal_invitations` RENAME COLUMN `member_id` TO `contact_id`;
--> statement-breakpoint
DROP INDEX IF EXISTS `portal_invitations_member_idx`;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `portal_invitations_contact_idx` ON `portal_invitations` (`contact_id`, `used_at`);
--> statement-breakpoint
ALTER TABLE `tasks` RENAME COLUMN `assignee_member_id` TO `assignee_contact_id`;
--> statement-breakpoint
ALTER TABLE `memory_episodes` RENAME COLUMN `member_identity` TO `person_identity`;
--> statement-breakpoint
ALTER TABLE `memory_episodes` RENAME COLUMN `member_name` TO `person_name`;
--> statement-breakpoint
CREATE TABLE `carry_attendance` AS SELECT `event_id`, `contact_id`, `status`, `comment`, `updated_at` FROM `attendance`;
--> statement-breakpoint
CREATE TABLE `carry_contact_link_tokens` AS SELECT `token`, `contact_id`, `expires_at`, `used_at`, `created_at` FROM `contact_link_tokens`;
--> statement-breakpoint
CREATE TABLE `carry_portal_invitations` AS SELECT `token`, `contact_id`, `expires_at`, `used_at`, `created_at` FROM `portal_invitations`;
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
	`google_subject` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `contacts_state_check` CHECK (`state` in ('active', 'inactive'))
);
--> statement-breakpoint
INSERT OR IGNORE INTO `contacts_next` (`id`, `organization_id`, `name`, `email`, `state`, `description`, `tags`, `google_subject`, `created_at`, `updated_at`)
SELECT
	`id`,
	coalesce(`organization_id`, ''),
	coalesce(`name`, ''),
	coalesce(`email`, ''),
	CASE WHEN `state` IN ('active', 'inactive') THEN `state` ELSE 'active' END,
	coalesce(`description`, ''),
	coalesce(`tags`, '[]'),
	`google_subject`,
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
CREATE UNIQUE INDEX IF NOT EXISTS `contacts_google_subject_unique` ON `contacts` (`google_subject`) WHERE `google_subject` IS NOT NULL;
--> statement-breakpoint
INSERT OR IGNORE INTO `attendance` (`event_id`, `contact_id`, `status`, `comment`, `updated_at`)
SELECT `event_id`, `contact_id`, `status`, `comment`, `updated_at` FROM `carry_attendance`
WHERE `contact_id` IN (SELECT `id` FROM `contacts`);
--> statement-breakpoint
INSERT OR IGNORE INTO `contact_link_tokens` (`token`, `contact_id`, `expires_at`, `used_at`, `created_at`)
SELECT `token`, `contact_id`, `expires_at`, `used_at`, `created_at` FROM `carry_contact_link_tokens`
WHERE `contact_id` IN (SELECT `id` FROM `contacts`);
--> statement-breakpoint
INSERT OR IGNORE INTO `portal_invitations` (`token`, `contact_id`, `expires_at`, `used_at`, `created_at`)
SELECT `token`, `contact_id`, `expires_at`, `used_at`, `created_at` FROM `carry_portal_invitations`
WHERE `contact_id` IN (SELECT `id` FROM `contacts`);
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
DROP TABLE `carry_attendance`;
--> statement-breakpoint
DROP TABLE `carry_contact_link_tokens`;
--> statement-breakpoint
DROP TABLE `carry_portal_invitations`;
--> statement-breakpoint
DROP TABLE `carry_contact_line_destinations`;
--> statement-breakpoint
DROP TABLE `carry_contact_list_entries`;
--> statement-breakpoint
DROP TABLE `carry_channel_handles`;
--> statement-breakpoint
-- A change a person made to a memory on 記憶 is recorded as theirs by the word the product uses.
UPDATE `memory_changes` SET `actor_kind` = 'person' WHERE `actor_kind` = 'member';
--> statement-breakpoint
-- A reminder Job queued before the roster was renamed may still carry the old key; nothing reads it.
UPDATE `jobs` SET `payload` = json_remove(`payload`, '$.memberId')
WHERE json_valid(`payload`) AND json_type(`payload`, '$.memberId') IS NOT NULL;
--> statement-breakpoint
PRAGMA defer_foreign_keys=OFF;
