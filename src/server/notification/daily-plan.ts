import { and, eq, isNotNull, isNull } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { alias } from "drizzle-orm/sqlite-core";
import { isJstDate } from "../../shared/notification/jst-date";
import { itemKey, type PlanLoan, planDeliveries } from "../../shared/notification/plan";
import type { Db } from "../db/client";
import {
  contacts,
  loans,
  notificationDeliveries,
  notificationItems,
  notificationRuns,
  users,
} from "../db/schema";

// Makes the plan for one JST date and stores it (docs/DESIGN.md section 7, step 2). The plan is
// stored once a day: the last statement of the batch inserts the `notification_runs` row, and the
// triggers of migrations/0001 then refuse any new delivery or item for that date. So the plans of
// 9:30 and 10:30 (if 9:00 failed) and any late loan cannot add or duplicate anything.

export type DailyPlanResult =
  | { created: false }
  | { created: true; deliveries: number; items: number };

// D1 allows 100 bound values per statement; an item row has 6 of them.
const ITEMS_PER_STATEMENT = 10;

async function planAlreadyFixed(db: Db, today: string): Promise<boolean> {
  const rows = await db
    .select({ jstDate: notificationRuns.jstDate })
    .from(notificationRuns)
    .where(eq(notificationRuns.jstDate, today))
    .limit(1);
  return rows.length > 0;
}

/** Every open money loan with a due date, with what the plan needs to know about both people. */
async function loadPlanLoans(db: Db): Promise<PlanLoan[]> {
  const owner = alias(users, "owner");
  const linked = alias(users, "linked");
  const rows = await db
    .select({
      id: loans.id,
      ownerUserId: loans.ownerUserId,
      ownerName: owner.displayName,
      contactId: loans.contactId,
      contactName: contacts.name,
      direction: loans.direction,
      amountYen: loans.amountYen,
      dueOn: loans.dueOn,
      returnedAt: loans.returnedAt,
      linkedUserId: contacts.linkedUserId,
      consentedAt: contacts.consentedAt,
      mutedAt: contacts.mutedAt,
      linkedIsFriend: linked.isFriend,
    })
    .from(loans)
    .innerJoin(contacts, eq(contacts.id, loans.contactId))
    .innerJoin(owner, eq(owner.id, loans.ownerUserId))
    .leftJoin(linked, eq(linked.id, contacts.linkedUserId))
    .where(and(isNull(loans.returnedAt), isNotNull(loans.dueOn), eq(loans.kind, "money")));

  const result: PlanLoan[] = [];
  for (const row of rows) {
    if (row.amountYen === null) continue; // not a money loan (the column check makes this rare)
    result.push({
      id: row.id,
      ownerUserId: row.ownerUserId,
      ownerName: row.ownerName,
      contactId: row.contactId,
      contactName: row.contactName,
      direction: row.direction,
      amountYen: row.amountYen,
      dueOn: row.dueOn,
      returnedAt: row.returnedAt,
      link:
        row.linkedUserId === null
          ? null
          : {
              userId: row.linkedUserId,
              isFriend: row.linkedIsFriend ?? false,
              consentedAt: row.consentedAt,
              mutedAt: row.mutedAt,
            },
    });
  }
  return result;
}

/** What was already notified for the open loans: the same (loan, due date, day) never goes out twice. */
async function loadPlannedKeys(db: Db): Promise<Set<string>> {
  const rows = await db
    .select({
      loanId: notificationItems.loanId,
      dueOn: notificationItems.dueOn,
      dayOffset: notificationItems.dayOffset,
    })
    .from(notificationItems)
    .innerJoin(loans, eq(loans.id, notificationItems.loanId))
    .where(isNull(loans.returnedAt));
  return new Set(rows.map((row) => itemKey(row.loanId, row.dueOn, row.dayOffset)));
}

/**
 * Makes and stores today's plan unless it is already fixed. Safe to call from every Cron: only
 * the first call that succeeds stores anything. If two Crons race, the second one's batch is
 * refused by the triggers as a whole, and it reports `created: false`.
 *
 * @param today the JST date, from toJstDate(now)
 * @throws RangeError if `today` is not a real 'YYYY-MM-DD' date (nothing is read or written)
 */
export async function ensureDailyPlan(db: Db, today: string): Promise<DailyPlanResult> {
  if (!isJstDate(today)) throw new RangeError("today must be a JST date in YYYY-MM-DD form");
  if (await planAlreadyFixed(db, today)) return { created: false };

  const [planLoans, planned] = await Promise.all([loadPlanLoans(db), loadPlannedKeys(db)]);
  const plans = planDeliveries(planLoans, today, planned);

  const statements: BatchItem<"sqlite">[] = [];
  let itemCount = 0;
  for (const plan of plans) {
    const deliveryId = crypto.randomUUID();
    statements.push(
      db.insert(notificationDeliveries).values({
        id: deliveryId,
        recipientUserId: plan.recipientUserId,
        jstDate: today,
      }),
    );
    for (let i = 0; i < plan.items.length; i += ITEMS_PER_STATEMENT) {
      statements.push(
        db.insert(notificationItems).values(
          plan.items.slice(i, i + ITEMS_PER_STATEMENT).map((item) => ({
            deliveryId,
            loanId: item.loanId,
            dueOn: item.dueOn,
            dayOffset: item.dayOffset,
            audience: item.audience,
          })),
        ),
      );
    }
    itemCount += plan.items.length;
  }
  // Last: once this row exists the day's plan is closed. A day with nothing to send still gets it.
  statements.push(db.insert(notificationRuns).values({ jstDate: today }));
  const [first, ...rest] = statements;

  try {
    // `first` exists: the run row is always there.
    if (first) await db.batch([first, ...rest]);
  } catch (error) {
    // Another Cron fixed the plan between our check and our batch: nothing of ours was stored.
    if (await planAlreadyFixed(db, today)) return { created: false };
    throw error;
  }
  return { created: true, deliveries: plans.length, items: itemCount };
}
