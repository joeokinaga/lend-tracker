import { and, asc, eq, inArray, lt, or, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { alias } from "drizzle-orm/sqlite-core";
import { isStillDeliverable } from "../../shared/notification/deliverable";
import { isJstDate } from "../../shared/notification/jst-date";
import { renderMessage } from "../../shared/notification/message";
import { compareItems, type PlanItem } from "../../shared/notification/plan";
import type { Db } from "../db/client";
import { contacts, loans, notificationDeliveries, notificationItems, users } from "../db/schema";
import { getRemainingQuota, type PushOutcome, pushText } from "./line-push";

// Sends today's deliveries (docs/DESIGN.md section 7, steps 3 to 9). Each delivery is one message
// for one person. Nothing here writes a message, a name or a LINE ID to the log: only counts,
// delivery IDs and statuses leave this file.

/** A delivery is tried at most this many times a day (9:00, 9:30, 10:30). */
export const MAX_ATTEMPTS = 3;
/** Below this many messages left this month, nothing more is sent (the quota is shared by everyone). */
export const QUOTA_FLOOR = 5;
/** A delivery left in `sending` longer than this was abandoned by a Worker that stopped. */
export const SENDING_STALE_MS = 10 * 60 * 1000;

export type SendSummary = {
  sent: string[];
  retry: string[];
  failedPermanent: string[];
  skippedQuota: string[];
  cancelled: string[];
};

export type Failure = {
  status: "retry" | "failed_permanent" | "skipped_quota";
  /** An HTTP status or a fixed code, never a body or a name. */
  lastError: string;
};

/**
 * What to record when a push did not get through (DESIGN.md section 7, the table of answers).
 * @param isFinalAttempt the 10:30 Cron, or the third try: nothing after this will be sent today
 */
export function settleFailure(
  outcome: Exclude<PushOutcome, { kind: "accepted" }>,
  isFinalAttempt: boolean,
): Failure {
  if (outcome.kind === "quota") return { status: "skipped_quota", lastError: "429" };
  if (outcome.kind === "transport") {
    return { status: isFinalAttempt ? "failed_permanent" : "retry", lastError: outcome.error };
  }
  // Worth trying again: LINE asked us to slow down, or had a fault on its side. Anything else
  // (400, 401, 403, ...) means the request itself is wrong and sending it again changes nothing.
  const retryable = outcome.status === 429 || outcome.status >= 500;
  return {
    status: retryable && !isFinalAttempt ? "retry" : "failed_permanent",
    lastError: String(outcome.status),
  };
}

const d = notificationDeliveries;
const CHUNK = 50;

type Row = {
  itemId: string;
  loanId: string;
  plannedDueOn: string;
  dayOffset: number;
  audience: PlanItem["audience"];
  ownerUserId: string;
  ownerName: string;
  contactId: string;
  contactName: string;
  direction: "lent" | "borrowed";
  amountYen: number | null;
  loanDueOn: string | null;
  returnedAt: string | null;
  linkedUserId: string | null;
  consentedAt: string | null;
  mutedAt: string | null;
};

function loadRows(db: Db, deliveryId: string): Promise<Row[]> {
  const owner = alias(users, "owner");
  return db
    .select({
      itemId: notificationItems.id,
      loanId: loans.id,
      plannedDueOn: notificationItems.dueOn,
      dayOffset: notificationItems.dayOffset,
      audience: notificationItems.audience,
      ownerUserId: loans.ownerUserId,
      ownerName: owner.displayName,
      contactId: contacts.id,
      contactName: contacts.name,
      direction: loans.direction,
      amountYen: loans.amountYen,
      loanDueOn: loans.dueOn,
      returnedAt: loans.returnedAt,
      linkedUserId: contacts.linkedUserId,
      consentedAt: contacts.consentedAt,
      mutedAt: contacts.mutedAt,
    })
    .from(notificationItems)
    .innerJoin(loans, eq(loans.id, notificationItems.loanId))
    .innerJoin(contacts, eq(contacts.id, loans.contactId))
    .innerJoin(owner, eq(owner.id, loans.ownerUserId))
    .where(
      and(eq(notificationItems.deliveryId, deliveryId), eq(notificationItems.status, "planned")),
    );
}

function toPlanItem(row: Row): PlanItem {
  const toBorrower = row.audience === "borrower";
  return {
    loanId: row.loanId,
    dueOn: row.plannedDueOn,
    dayOffset: row.dayOffset,
    audience: row.audience,
    partyId: toBorrower ? row.ownerUserId : row.contactId,
    partyName: toBorrower ? row.ownerName : row.contactName,
    amountYen: row.amountYen ?? 0,
  };
}

function setItems(db: Db, ids: string[], status: "sent" | "cancelled"): BatchItem<"sqlite">[] {
  const statements: BatchItem<"sqlite">[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    statements.push(
      db
        .update(notificationItems)
        .set({ status })
        .where(
          and(
            inArray(notificationItems.id, ids.slice(i, i + CHUNK)),
            eq(notificationItems.status, "planned"),
          ),
        ),
    );
  }
  return statements;
}

async function run(db: Db, statements: BatchItem<"sqlite">[]) {
  const [first, ...rest] = statements;
  if (first) await db.batch([first, ...rest]);
}

/**
 * @param context.today the JST date, from toJstDate(now)
 * @param context.isLastSlot the 10:30 Cron: a failure that could be retried is final now
 */
export async function sendTodaysDeliveries(
  db: Db,
  context: {
    now: Date;
    today: string;
    isLastSlot: boolean;
    fetchFn: typeof fetch;
    accessToken: string;
    /** The link to the app (a LIFF URL), written into the message. */
    appUrl: string;
  },
): Promise<SendSummary> {
  const { now, today, isLastSlot, fetchFn, accessToken, appUrl } = context;
  if (!isJstDate(today)) throw new RangeError("today must be a JST date in YYYY-MM-DD form");
  const summary: SendSummary = {
    sent: [],
    retry: [],
    failedPermanent: [],
    skippedQuota: [],
    cancelled: [],
  };

  const staleBefore = new Date(now.getTime() - SENDING_STALE_MS).toISOString();
  // A delivery that may be sent now: never tried, to be tried again, or abandoned mid-send.
  const claimable = or(
    and(eq(d.status, "pending"), eq(d.attempts, 0)),
    and(eq(d.status, "retry"), lt(d.attempts, MAX_ATTEMPTS)),
    and(eq(d.status, "sending"), lt(d.attempts, MAX_ATTEMPTS), lt(d.updatedAt, staleBefore)),
  );

  const candidates = await db
    .select({ id: d.id, recipientUserId: d.recipientUserId, retryKey: d.retryKey })
    .from(d)
    .where(and(eq(d.jstDate, today), claimable))
    .orderBy(asc(d.id));
  if (candidates.length === 0) return summary;

  // One look at the monthly count for the whole run, then counted down as messages go out.
  let remaining = await getRemainingQuota(fetchFn, accessToken);

  for (const candidate of candidates) {
    const [recipient] = await db
      .select({ lineUserId: users.lineUserId, isFriend: users.isFriend })
      .from(users)
      .where(eq(users.id, candidate.recipientUserId))
      .limit(1);

    // 1. The check right before sending: cancel what is no longer true.
    const rows = await loadRows(db, candidate.id);
    const valid: Row[] = [];
    const staleItemIds: string[] = [];
    for (const row of rows) {
      const keep =
        recipient !== undefined &&
        row.amountYen !== null &&
        isStillDeliverable({
          audience: row.audience,
          plannedDueOn: row.plannedDueOn,
          loan: {
            ownerUserId: row.ownerUserId,
            direction: row.direction,
            dueOn: row.loanDueOn,
            returnedAt: row.returnedAt,
          },
          contact: {
            linkedUserId: row.linkedUserId,
            consentedAt: row.consentedAt,
            mutedAt: row.mutedAt,
          },
          recipient: { userId: candidate.recipientUserId, isFriend: recipient.isFriend },
        });
      if (keep) valid.push(row);
      else staleItemIds.push(row.itemId);
    }

    if (valid.length === 0 || recipient === undefined) {
      await run(db, [
        ...setItems(db, staleItemIds, "cancelled"),
        db
          .update(d)
          .set({ status: "cancelled" })
          .where(and(eq(d.id, candidate.id), eq(d.jstDate, today), claimable)),
      ]);
      summary.cancelled.push(candidate.id);
      continue;
    }
    if (staleItemIds.length > 0) await run(db, setItems(db, staleItemIds, "cancelled"));

    // 2. Too little of the month's quota left: do not send (and do not try, so nothing is lost
    // to a 429 that would only repeat).
    if (remaining !== null && remaining <= QUOTA_FLOOR) {
      await db
        .update(d)
        .set({ status: "skipped_quota", lastError: "quota_low" })
        .where(and(eq(d.id, candidate.id), eq(d.jstDate, today), claimable));
      summary.skippedQuota.push(candidate.id);
      continue;
    }

    // 3. Claim it. Only a Cron that gets a row back sends; another Cron that tries at the same
    // moment finds it already `sending`.
    const [claimed] = await db
      .update(d)
      .set({ status: "sending", attempts: sql`${d.attempts} + 1` })
      .where(and(eq(d.id, candidate.id), eq(d.jstDate, today), claimable))
      .returning({ attempts: d.attempts });
    if (!claimed) continue;

    // 4. Write and send. The same Retry-Key every time, so a push that LINE already accepted is
    // answered with 409 and not delivered twice.
    const message = renderMessage(
      { items: valid.map(toPlanItem).sort(compareItems) },
      { today, appUrl },
    );
    const outcome = await pushText(fetchFn, accessToken, {
      to: recipient.lineUserId,
      retryKey: candidate.retryKey,
      text: message.text,
    });

    // 5. Record what happened.
    if (outcome.kind === "accepted") {
      await run(db, [
        db
          .update(d)
          .set({ status: "sent", sentAt: now.toISOString(), lastError: null })
          .where(and(eq(d.id, candidate.id), eq(d.status, "sending"))),
        ...setItems(
          db,
          valid.map((row) => row.itemId),
          "sent",
        ),
      ]);
      if (remaining !== null) remaining -= 1;
      summary.sent.push(candidate.id);
      continue;
    }
    const failure = settleFailure(outcome, isLastSlot || claimed.attempts >= MAX_ATTEMPTS);
    await db
      .update(d)
      .set({ status: failure.status, lastError: failure.lastError })
      .where(and(eq(d.id, candidate.id), eq(d.status, "sending")));
    if (failure.status === "retry") summary.retry.push(candidate.id);
    else if (failure.status === "skipped_quota") {
      summary.skippedQuota.push(candidate.id);
      remaining = 0; // the month is used up: stop pushing the rest of today's deliveries
    } else summary.failedPermanent.push(candidate.id);
  }
  return summary;
}
