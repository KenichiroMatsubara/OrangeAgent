-- A Contact never signs in, so Control D1 no longer routes a Contact's Google account to an Account.
DROP INDEX IF EXISTS `member_logins_organization_idx`;
--> statement-breakpoint
DROP TABLE IF EXISTS `member_logins`;
