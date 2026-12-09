-- Hand-written (drizzle-kit cannot express triggers). See DESIGN.md §4, §7 and §10.
-- A table rebuild drops its triggers: any future rebuild of notification_deliveries or
-- notification_items must re-create the triggers below in the same migration.
-- Comparisons use IS / IS NOT so that NULLs compare as values.

-- The plan for a JST date is fixed once its notification_runs row exists (inserted last in the
-- 9:00 planning batch). Late loans and retries at 9:30 / 10:30 cannot add a delivery for that date.
CREATE TRIGGER `deliveries_reject_after_plan`
BEFORE INSERT ON `notification_deliveries`
WHEN EXISTS (SELECT 1 FROM `notification_runs` WHERE `jst_date` = NEW.`jst_date`)
BEGIN
	SELECT RAISE(ABORT, 'notification plan already fixed for this date');
END;
--> statement-breakpoint
-- Same rule for UPDATE: a delivery cannot be moved into a fixed date, or handed to another
-- recipient there. Status / attempts updates by the sender do not touch these columns.
CREATE TRIGGER `deliveries_reject_move_into_plan`
BEFORE UPDATE OF `jst_date`, `recipient_user_id` ON `notification_deliveries`
WHEN (OLD.`jst_date` IS NOT NEW.`jst_date` OR OLD.`recipient_user_id` IS NOT NEW.`recipient_user_id`)
	AND EXISTS (SELECT 1 FROM `notification_runs` WHERE `jst_date` = NEW.`jst_date`)
BEGIN
	SELECT RAISE(ABORT, 'notification plan already fixed for this date');
END;
--> statement-breakpoint
-- A delivery never goes back: attempts only grow, and once it has left 'pending' it cannot return.
-- Without this, resetting to pending / attempts = 0 would reopen it to new items.
-- Normal flow (DESIGN.md §7): pending -> sending -> sent | retry | failed_permanent | cancelled,
-- retry -> sending, pending -> skipped_quota | cancelled.
CREATE TRIGGER `deliveries_reject_rewind`
BEFORE UPDATE OF `status`, `attempts` ON `notification_deliveries`
WHEN NEW.`attempts` < OLD.`attempts`
	OR (NEW.`status` = 'pending' AND OLD.`status` IS NOT 'pending')
BEGIN
	SELECT RAISE(ABORT, 'notification delivery cannot be rewound');
END;
--> statement-breakpoint
-- Items may only join a delivery that is still pending, has never been attempted, and whose
-- date is not yet fixed. LINE answers a reused retry key with 409, so anything added after an
-- attempt would be recorded as sent without being delivered.
CREATE TRIGGER `items_reject_closed_delivery`
BEFORE INSERT ON `notification_items`
WHEN EXISTS (
	SELECT 1 FROM `notification_deliveries` d
	WHERE d.`id` = NEW.`delivery_id`
		AND (
			d.`status` <> 'pending'
			OR d.`attempts` > 0
			OR EXISTS (SELECT 1 FROM `notification_runs` r WHERE r.`jst_date` = d.`jst_date`)
		)
)
BEGIN
	SELECT RAISE(ABORT, 'notification delivery is closed to new items');
END;
--> statement-breakpoint
-- An item is history: only its status may change, so it cannot be moved into another delivery
-- or re-pointed at another loan / due date / stage. Re-setting the same values is allowed.
CREATE TRIGGER `items_reject_identity_change`
BEFORE UPDATE OF `delivery_id`, `loan_id`, `due_on`, `day_offset`, `audience` ON `notification_items`
WHEN OLD.`delivery_id` IS NOT NEW.`delivery_id`
	OR OLD.`loan_id` IS NOT NEW.`loan_id`
	OR OLD.`due_on` IS NOT NEW.`due_on`
	OR OLD.`day_offset` IS NOT NEW.`day_offset`
	OR OLD.`audience` IS NOT NEW.`audience`
BEGIN
	SELECT RAISE(ABORT, 'notification item identity is immutable');
END;
