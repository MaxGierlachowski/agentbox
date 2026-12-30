CREATE TABLE `invites` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text,
	`role` text NOT NULL,
	`projects` text,
	`invited_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`closed_at` integer
);
--> statement-breakpoint
CREATE TABLE `join_links` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`target` text NOT NULL,
	`created_by` text NOT NULL,
	`iroh_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`ended` text
);
--> statement-breakpoint
CREATE TABLE `roles` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`rights` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `audit_log` ADD `user_id` text;--> statement-breakpoint
ALTER TABLE `audit_log` ADD `target` text;--> statement-breakpoint
CREATE INDEX `audit_log_at_idx` ON `audit_log` (`at`);--> statement-breakpoint
ALTER TABLE `devices` ADD `confirmed_at` integer;--> statement-breakpoint
ALTER TABLE `login_links` ADD `user_id` text;--> statement-breakpoint
ALTER TABLE `pairings` ADD `user_id` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `user_id` text;--> statement-breakpoint
ALTER TABLE `users` ADD `username` text;--> statement-breakpoint
ALTER TABLE `users` ADD `rights` text;--> statement-breakpoint
ALTER TABLE `users` ADD `projects` text;--> statement-breakpoint
ALTER TABLE `users` ADD `color` text DEFAULT 'gray' NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `role_set_here` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `name_set_here` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `opened_at` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `last_seen_at` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `suspended_at` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `removed_at` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `users_email_unique` ON `users` (`email`) WHERE email <> '' and removed_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX `users_username_unique` ON `users` (`username`) WHERE removed_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX `users_external_id_unique` ON `users` (`external_id`);--> statement-breakpoint
-- What nobody was named on belonged to the owner.
UPDATE `sessions` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner');--> statement-breakpoint
UPDATE `login_links` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner');--> statement-breakpoint
UPDATE `pairings` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner') WHERE `member` IS NULL;--> statement-breakpoint
-- An open code of a Cloud person would pair a device for nobody.
DELETE FROM `pairings` WHERE `member` IS NOT NULL;--> statement-breakpoint
-- Cloud people with a device become members; the next report to the Cloud corrects their role.
INSERT INTO `users` (`id`, `email`, `name`, `password_hash`, `role`, `auth_provider`, `external_id`, `created_at`)
SELECT lower(hex(randomblob(16))), '', coalesce(max(`member_name`), ''), '', 'member', 'cloud', `member`, min(`created_at`)
FROM `devices` WHERE `member` IS NOT NULL AND `revoked_at` IS NULL GROUP BY `member`;--> statement-breakpoint
UPDATE `devices` SET `user_id` = (SELECT `id` FROM `users` WHERE `external_id` = `devices`.`member`), `confirmed_at` = `created_at`
WHERE `member` IS NOT NULL AND `revoked_at` IS NULL;--> statement-breakpoint
UPDATE `users` SET `color` = CASE rowid % 6 WHEN 0 THEN 'pink' WHEN 1 THEN 'violet' WHEN 2 THEN 'teal' WHEN 3 THEN 'amber' WHEN 4 THEN 'blue' ELSE 'green' END;
