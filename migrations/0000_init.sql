CREATE TABLE `contacts` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_user_id` text NOT NULL,
	`name` text NOT NULL,
	`linked_user_id` text,
	`linked_at` text,
	`consented_at` text,
	`muted_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`linked_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "contacts_name_not_blank" CHECK(length(trim("contacts"."name")) > 0),
	CONSTRAINT "contacts_not_self_linked" CHECK("contacts"."linked_user_id" IS NULL OR "contacts"."linked_user_id" <> "contacts"."owner_user_id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `contacts_id_owner_uq` ON `contacts` (`id`,`owner_user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `contacts_owner_linked_uq` ON `contacts` (`owner_user_id`,`linked_user_id`);--> statement-breakpoint
CREATE INDEX `contacts_linked_user_id_idx` ON `contacts` (`linked_user_id`);--> statement-breakpoint
CREATE TABLE `invites` (
	`id` text PRIMARY KEY NOT NULL,
	`contact_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`expires_at` text NOT NULL,
	`used_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`contact_id`) REFERENCES `contacts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `invites_token_hash_unique` ON `invites` (`token_hash`);--> statement-breakpoint
CREATE INDEX `invites_contact_id_idx` ON `invites` (`contact_id`);--> statement-breakpoint
CREATE TABLE `loans` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_user_id` text NOT NULL,
	`contact_id` text NOT NULL,
	`direction` text NOT NULL,
	`kind` text DEFAULT 'money' NOT NULL,
	`amount_yen` integer,
	`item_name` text,
	`lent_on` text NOT NULL,
	`due_on` text,
	`memo` text,
	`returned_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`contact_id`,`owner_user_id`) REFERENCES `contacts`(`id`,`owner_user_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "loans_direction_valid" CHECK("loans"."direction" IN ('lent', 'borrowed')),
	CONSTRAINT "loans_kind_fields" CHECK(("loans"."kind" = 'money' AND typeof("loans"."amount_yen") = 'integer'
          AND "loans"."amount_yen" BETWEEN 1 AND 10000000 AND "loans"."item_name" IS NULL)
        OR ("loans"."kind" = 'item' AND "loans"."item_name" IS NOT NULL AND length(trim("loans"."item_name")) > 0)),
	CONSTRAINT "loans_lent_on_format" CHECK(lent_on GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
	CONSTRAINT "loans_due_on_format" CHECK("loans"."due_on" IS NULL OR due_on GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
	CONSTRAINT "loans_due_after_lent" CHECK("loans"."due_on" IS NULL OR "loans"."due_on" >= "loans"."lent_on")
);
--> statement-breakpoint
CREATE INDEX `loans_owner_returned_idx` ON `loans` (`owner_user_id`,`returned_at`);--> statement-breakpoint
CREATE INDEX `loans_contact_id_idx` ON `loans` (`contact_id`);--> statement-breakpoint
CREATE INDEX `loans_due_on_open_idx` ON `loans` (`due_on`) WHERE "loans"."returned_at" IS NULL;--> statement-breakpoint
CREATE TABLE `notification_deliveries` (
	`id` text PRIMARY KEY NOT NULL,
	`recipient_user_id` text NOT NULL,
	`jst_date` text NOT NULL,
	`retry_key` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`sent_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`recipient_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "deliveries_jst_date_format" CHECK(jst_date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
	CONSTRAINT "deliveries_status_valid" CHECK("notification_deliveries"."status" IN ('pending', 'sending', 'sent', 'retry', 'failed_permanent', 'skipped_quota', 'cancelled')),
	CONSTRAINT "deliveries_attempts_non_negative" CHECK("notification_deliveries"."attempts" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `notification_deliveries_retry_key_unique` ON `notification_deliveries` (`retry_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `deliveries_recipient_date_uq` ON `notification_deliveries` (`recipient_user_id`,`jst_date`);--> statement-breakpoint
CREATE INDEX `deliveries_date_status_idx` ON `notification_deliveries` (`jst_date`,`status`);--> statement-breakpoint
CREATE TABLE `notification_items` (
	`id` text PRIMARY KEY NOT NULL,
	`delivery_id` text NOT NULL,
	`loan_id` text NOT NULL,
	`due_on` text NOT NULL,
	`day_offset` integer NOT NULL,
	`audience` text NOT NULL,
	`status` text DEFAULT 'planned' NOT NULL,
	FOREIGN KEY (`delivery_id`) REFERENCES `notification_deliveries`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`loan_id`) REFERENCES `loans`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "items_due_on_format" CHECK(due_on GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
	CONSTRAINT "items_audience_valid" CHECK("notification_items"."audience" IN ('borrower', 'forward', 'self')),
	CONSTRAINT "items_status_valid" CHECK("notification_items"."status" IN ('planned', 'sent', 'cancelled'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `items_loan_due_offset_uq` ON `notification_items` (`loan_id`,`due_on`,`day_offset`);--> statement-breakpoint
CREATE INDEX `items_delivery_id_idx` ON `notification_items` (`delivery_id`);--> statement-breakpoint
CREATE TABLE `notification_runs` (
	`jst_date` text PRIMARY KEY NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT "runs_jst_date_format" CHECK(jst_date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]')
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`expires_at` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `sessions_user_id_idx` ON `sessions` (`user_id`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`line_user_id` text NOT NULL,
	`display_name` text NOT NULL,
	`is_friend` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_line_user_id_unique` ON `users` (`line_user_id`);