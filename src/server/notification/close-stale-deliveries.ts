import { and, eq, gt, lt } from "drizzle-orm";
import { isJstDate } from "../../shared/notification/jst-date";
import type { Db } from "../db/client";
import { notificationDeliveries } from "../db/schema";

/**
 * `last_error` values for deliveries closed after their day ended (DESIGN.md §7).
 * Codes only — never message bodies or user data.
 */
export const STALE_DELIVERY_ERRORS = {
  /** Left in `sending` (the Worker stopped mid-push), or `pending` after an attempt: LINE may have accepted it. */
  resultUnknown: "result_unknown",
  /** Left in `pending` with no attempt: never pushed, so it was certainly not sent. */
  notAttempted: "not_attempted",
} as const;

export type ClosedStaleDeliveries = {
  /** Was `sending`, or `pending` with attempts >= 1; outcome unknown. */
  resultUnknownIds: string[];
  /** Was `retry`; `last_error` keeps what the last attempt recorded (an HTTP status, `timeout` or `network_error`). */
  retryExhaustedIds: string[];
  /** Was `pending` with attempts = 0; never attempted. */
  notAttemptedIds: string[];
};

/**
 * Run first in every Cron. Closes deliveries from days before `today` (JST 'YYYY-MM-DD') that
 * were never resolved, so no `pending` / `retry` / `sending` outlives its day. They become
 * `failed_permanent` and are never resent: a reminder must not arrive a day late, and an attempted
 * one may already have been delivered (its Retry-Key is only valid for 24h).
 * Deliveries dated `today` or later are never touched. Idempotent.
 *
 * @throws RangeError if `today` is not a real 'YYYY-MM-DD' date. Dates compare as strings, so a
 *   malformed `today` (e.g. a date-time) would sort after today's rows and close them.
 */
export async function closeStaleDeliveries(db: Db, today: string): Promise<ClosedStaleDeliveries> {
  // The input is not echoed: the message stays the same whatever the caller passed.
  if (!isJstDate(today)) throw new RangeError("today must be a JST date in YYYY-MM-DD form");

  const d = notificationDeliveries;
  const before = (status: "pending" | "retry" | "sending") =>
    and(lt(d.jstDate, today), eq(d.status, status));
  const ids = { id: d.id };
  const resultUnknown = {
    status: "failed_permanent",
    lastError: STALE_DELIVERY_ERRORS.resultUnknown,
  } as const;

  // One batch = one transaction: either every stale delivery is closed or none is.
  // The four WHERE clauses are disjoint, so no row is updated twice.
  const [sending, attemptedPending, exhausted, notAttempted] = await db.batch([
    db.update(d).set(resultUnknown).where(before("sending")).returning(ids),
    // Not produced by the normal flow, but an attempt was made, so it may have been delivered.
    db
      .update(d)
      .set(resultUnknown)
      .where(and(before("pending"), gt(d.attempts, 0)))
      .returning(ids),
    // last_error keeps what the last attempt recorded, like a failure at 10:30.
    db.update(d).set({ status: "failed_permanent" }).where(before("retry")).returning(ids),
    db
      .update(d)
      .set({ status: "failed_permanent", lastError: STALE_DELIVERY_ERRORS.notAttempted })
      .where(and(before("pending"), eq(d.attempts, 0)))
      .returning(ids),
  ]);

  return {
    resultUnknownIds: [...sending, ...attemptedPending].map((r) => r.id),
    retryExhaustedIds: exhausted.map((r) => r.id),
    notAttemptedIds: notAttempted.map((r) => r.id),
  };
}
