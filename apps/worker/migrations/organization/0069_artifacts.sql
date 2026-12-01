-- Artifacts: small apps the agent writes for the Account. `artifacts` names
-- each and says which revision of its page is shown, `artifact_revisions`
-- keeps each revision of the page as the one HTML file it is, and
-- `artifact_documents` holds every Artifact's documents as JSON text, in
-- collections the page names. The shape of a document is the page's own, so
-- no Artifact ever adds a table.
--
-- New tables that no earlier code wrote, so no row exists for them to fail on.
CREATE TABLE IF NOT EXISTS `artifacts` (
  `id` text PRIMARY KEY NOT NULL,
  `name` text NOT NULL,
  `title` text NOT NULL,
  `revision` integer DEFAULT 1 NOT NULL,
  `data_bytes` integer DEFAULT 0 NOT NULL,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `artifacts_name_unique` ON `artifacts` (`name`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `artifact_revisions` (
  `artifact_id` text NOT NULL,
  `revision` integer NOT NULL,
  `title` text NOT NULL,
  `html` text NOT NULL,
  `created_at` text NOT NULL,
  PRIMARY KEY(`artifact_id`, `revision`),
  FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `artifact_documents` (
  `artifact_id` text NOT NULL,
  `collection` text NOT NULL,
  `id` text NOT NULL,
  `body` text NOT NULL,
  `version` integer DEFAULT 1 NOT NULL,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  PRIMARY KEY(`artifact_id`, `collection`, `id`),
  FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade
);
