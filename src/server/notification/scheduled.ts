import { CRON_SLOTS } from "../../shared/notification/cron-slots";
import { toJstDate } from "../../shared/notification/jst-date";
import { createDb } from "../db/client";
import { closeStaleDeliveries } from "./close-stale-deliveries";
import { ensureDailyPlan } from "./daily-plan";
import { sendTodaysDeliveries } from "./send";

// What a Cron Trigger does (docs/DESIGN.md section 7). Three Crons a day, in UTC:
//   0 0 * * *    JST 9:00   make the day's plan and send
//   30 0 * * *   JST 9:30   send again what failed (make the plan too, if 9:00 could not)
//   30 1 * * *   JST 10:30  the last one: a failure that could be retried is final now
// The `crons` in wrangler.jsonc (env.production) must be exactly these strings.

export type ScheduledEnv = {
  DB: D1Database;
  LINE_CHANNEL_ACCESS_TOKEN?: string | undefined;
  /** The LIFF ID, for the link to the app in the message. A setting of the account, not a secret. */
  LIFF_ID?: string | undefined;
};

// Only counts, delivery IDs and statuses are logged: never a name, a LINE ID or a message.
const ids = (list: string[]) => (list.length === 0 ? "" : ` [${list.join(",")}]`);

/**
 * @param cron the schedule that fired (`controller.cron`)
 * @param now when it was due (`controller.scheduledTime`); "today" in Japan comes from this
 * @throws after every step was tried, if one of them failed (so the failure shows in the logs of the run)
 */
export async function runScheduled(
  cron: string,
  env: ScheduledEnv,
  now: Date,
  fetchFn: typeof fetch = (...args) => fetch(...args),
): Promise<void> {
  const slot = (CRON_SLOTS as Record<string, "first" | "second" | "last" | undefined>)[cron];
  if (!slot) {
    console.error("[cron] unknown schedule: nothing was done");
    throw new Error("unknown schedule");
  }
  const accessToken = env.LINE_CHANNEL_ACCESS_TOKEN?.trim();
  const liffId = env.LIFF_ID?.trim();
  if (!accessToken || !liffId) {
    // Without these nothing can be sent, and a plan that is never sent would only use up the day.
    console.error("[cron] LINE_CHANNEL_ACCESS_TOKEN or LIFF_ID is not set: nothing was done");
    throw new Error("notification settings are missing");
  }

  const db = createDb(env.DB);
  const today = toJstDate(now);
  const failures: string[] = [];
  const attempt = async (step: string, work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      // The name only: a database error message can contain values.
      console.error(`[cron] ${step} failed (${error instanceof Error ? error.name : "unknown"})`);
      failures.push(step);
    }
  };

  await attempt("close", async () => {
    const closed = await closeStaleDeliveries(db, today);
    const total =
      closed.resultUnknownIds.length +
      closed.retryExhaustedIds.length +
      closed.notAttemptedIds.length;
    if (total > 0) {
      console.log(
        `[cron] closed deliveries of earlier days: result_unknown ${closed.resultUnknownIds.length}${ids(closed.resultUnknownIds)}, retry_exhausted ${closed.retryExhaustedIds.length}${ids(closed.retryExhaustedIds)}, not_attempted ${closed.notAttemptedIds.length}${ids(closed.notAttemptedIds)}`,
      );
    }
  });

  await attempt("plan", async () => {
    const plan = await ensureDailyPlan(db, today);
    console.log(
      plan.created
        ? `[cron] plan made: ${plan.deliveries} deliveries, ${plan.items} items`
        : "[cron] plan already fixed",
    );
  });

  await attempt("send", async () => {
    const sent = await sendTodaysDeliveries(db, {
      now,
      today,
      isLastSlot: slot === "last",
      fetchFn,
      accessToken,
      appUrl: `https://liff.line.me/${encodeURIComponent(liffId)}`,
    });
    console.log(
      `[cron] sent ${sent.sent.length}${ids(sent.sent)}, retry ${sent.retry.length}${ids(sent.retry)}, failed_permanent ${sent.failedPermanent.length}${ids(sent.failedPermanent)}, skipped_quota ${sent.skippedQuota.length}${ids(sent.skippedQuota)}, cancelled ${sent.cancelled.length}${ids(sent.cancelled)}`,
    );
  });

  if (failures.length > 0) throw new Error(`steps failed: ${failures.join(", ")}`);
}
