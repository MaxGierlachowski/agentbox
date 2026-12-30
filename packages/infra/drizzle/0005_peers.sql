CREATE TABLE `peer_outbox` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`peer` text NOT NULL,
	`id` text NOT NULL,
	`body` text NOT NULL,
	`result` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `peer_outbox_message` ON `peer_outbox` (`peer`,`id`);--> statement-breakpoint
CREATE TABLE `peer_seen` (
	`peer` text NOT NULL,
	`id` text NOT NULL,
	`hash` text NOT NULL,
	`refused` text,
	`at` integer NOT NULL,
	PRIMARY KEY(`peer`, `id`)
);
--> statement-breakpoint
CREATE TABLE `peers` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text DEFAULT '' NOT NULL,
	`label` text,
	`relation` text DEFAULT 'team' NOT NULL,
	`state` text NOT NULL,
	`endpoint_id` text,
	`relay_url` text,
	`in_key` text,
	`code` text,
	`person` text,
	`contact` text NOT NULL,
	`invited_by` text NOT NULL,
	`tell` text,
	`is_gone` integer DEFAULT false NOT NULL,
	`seen_at` integer,
	`created_at` integer NOT NULL,
	`ended_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `peers_in_key_unique` ON `peers` (`in_key`);