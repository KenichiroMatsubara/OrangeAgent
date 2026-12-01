-- The Control D1 table that routes a Contact's Google account to its Account is named for Contacts.
ALTER TABLE `member_logins` RENAME TO `contact_logins`;
--> statement-breakpoint
DROP INDEX IF EXISTS `member_logins_organization_idx`;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `contact_logins_organization_idx` ON `contact_logins` (`organization_id`);
