import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { notificationDeliveries, notificationItems } from "../db/schema";
import {
  createContact,
  createDelivery,
  createItem,
  createLoan,
  createUser,
  testDb,
} from "../test/factories";
import { closeStaleDeliveries, STALE_DELIVERY_ERRORS } from "./close-stale-deliveries";
import { TRANSPORT_ERRORS } from "./delivery-errors";

// Storage is shared within this file, so every test uses its own dates and checks its own rows.

type State = Partial<typeof notificationDeliveries.$inferInsert>;

/** A delivery that reached `state` through the normal transitions (the rewind trigger forbids shortcuts). */
async function deliveryIn(jstDate: string, state: State = {}) {
  const user = await createUser();
  const delivery = await createDelivery(user.id, jstDate);
  if (Object.keys(state).length > 0) {
    await testDb()
      .update(notificationDeliveries)
      .set(state)
      .where(eq(notificationDeliveries.id, delivery.id));
  }
  return delivery.id;
}

async function stateOf(id: string) {
  const [row] = await testDb()
    .select({
      status: notificationDeliveries.status,
      attempts: notificationDeliveries.attempts,
      lastError: notificationDeliveries.lastError,
    })
    .from(notificationDeliveries)
    .where(eq(notificationDeliveries.id, id));
  return row;
}

async function allDeliveries() {
  return testDb().select().from(notificationDeliveries).orderBy(notificationDeliveries.id);
}

describe("closeStaleDeliveries: deliveries from earlier days", () => {
  it("closes a leftover sending as failed_permanent with an unknown result", async () => {
    const id = await deliveryIn("2028-01-09", { status: "sending", attempts: 3 });
    const closed = await closeStaleDeliveries(testDb(), "2028-01-10");
    expect(closed.resultUnknownIds).toContain(id);
    expect(await stateOf(id)).toEqual({
      status: "failed_permanent",
      attempts: 3,
      lastError: STALE_DELIVERY_ERRORS.resultUnknown,
    });
  });

  it.each(["503", "429", TRANSPORT_ERRORS.timeout, TRANSPORT_ERRORS.networkError])(
    "closes a leftover retry as failed_permanent and keeps last_error %s",
    async (lastError) => {
      const id = await deliveryIn("2028-02-09", { status: "retry", attempts: 2, lastError });
      const closed = await closeStaleDeliveries(testDb(), "2028-02-10");
      expect(closed.retryExhaustedIds).toContain(id);
      expect(await stateOf(id)).toEqual({ status: "failed_permanent", attempts: 2, lastError });
    },
  );

  it("closes a leftover pending that was never attempted as not_attempted", async () => {
    const id = await deliveryIn("2028-03-09");
    const closed = await closeStaleDeliveries(testDb(), "2028-03-10");
    expect(closed.notAttemptedIds).toContain(id);
    expect(closed.resultUnknownIds).not.toContain(id);
    expect(await stateOf(id)).toEqual({
      status: "failed_permanent",
      attempts: 0,
      lastError: STALE_DELIVERY_ERRORS.notAttempted,
    });
  });

  it("closes a leftover pending with an attempt as result_unknown (it may have been delivered)", async () => {
    // Not produced by the normal flow (attempts grows only on the move to sending), but allowed by the DB.
    const id = await deliveryIn("2028-03-19", { attempts: 1 });
    const closed = await closeStaleDeliveries(testDb(), "2028-03-20");
    expect(closed.resultUnknownIds).toContain(id);
    expect(closed.notAttemptedIds).not.toContain(id);
    expect(await stateOf(id)).toEqual({
      status: "failed_permanent",
      attempts: 1,
      lastError: STALE_DELIVERY_ERRORS.resultUnknown,
    });
  });

  it("also closes deliveries several days old (e.g. every Cron failed for days)", async () => {
    const id = await deliveryIn("2028-04-01", { status: "retry", attempts: 1, lastError: "500" });
    await closeStaleDeliveries(testDb(), "2028-04-10");
    expect((await stateOf(id))?.status).toBe("failed_permanent");
  });

  it.each([
    { status: "sent", attempts: 1, lastError: null },
    { status: "failed_permanent", attempts: 1, lastError: "400" },
    { status: "skipped_quota", attempts: 0, lastError: null },
    { status: "cancelled", attempts: 0, lastError: null },
  ] as const)("leaves a finished $status delivery as it is", async (state) => {
    const id = await deliveryIn("2028-05-09", state);
    await closeStaleDeliveries(testDb(), "2028-05-10");
    expect(await stateOf(id)).toEqual(state);
  });

  it("does not resend or touch the items (they stay planned, never sent)", async () => {
    const db = testDb();
    const user = await createUser();
    const contact = await createContact(user.id);
    const loan = await createLoan(user.id, contact.id);
    const delivery = await createDelivery(user.id, "2028-06-09");
    await createItem(delivery.id, loan.id);
    await db
      .update(notificationDeliveries)
      .set({ status: "retry", attempts: 1, lastError: "500" })
      .where(eq(notificationDeliveries.id, delivery.id));

    await closeStaleDeliveries(db, "2028-06-10");

    const items = await db
      .select({ status: notificationItems.status })
      .from(notificationItems)
      .where(eq(notificationItems.deliveryId, delivery.id));
    expect(items).toEqual([{ status: "planned" }]);
    // attempts did not grow: nothing was pushed.
    expect((await stateOf(delivery.id))?.attempts).toBe(1);
  });

  it("is idempotent: a second run closes nothing", async () => {
    const id = await deliveryIn("2028-07-09", { status: "sending", attempts: 1 });
    const first = await closeStaleDeliveries(testDb(), "2028-07-10");
    const again = await closeStaleDeliveries(testDb(), "2028-07-10");
    expect(first.resultUnknownIds).toContain(id);
    expect(again).toEqual({ resultUnknownIds: [], retryExhaustedIds: [], notAttemptedIds: [] });
    expect(await stateOf(id)).toEqual({
      status: "failed_permanent",
      attempts: 1,
      lastError: STALE_DELIVERY_ERRORS.resultUnknown,
    });
  });

  it("runs safely when two Crons call it at the same time: each delivery is closed once", async () => {
    const ids = [
      await deliveryIn("2028-07-19", { status: "sending", attempts: 1 }),
      await deliveryIn("2028-07-19", { status: "retry", attempts: 1, lastError: "500" }),
      await deliveryIn("2028-07-19"),
    ];

    const results = await Promise.all([
      closeStaleDeliveries(testDb(), "2028-07-20"),
      closeStaleDeliveries(testDb(), "2028-07-20"),
    ]);

    const closed = results.flatMap((r) => Object.values(r).flat());
    expect(new Set(closed).size).toBe(closed.length); // no ID reported twice
    expect(closed).toEqual(expect.arrayContaining(ids));
    for (const id of ids) expect((await stateOf(id))?.status).toBe("failed_permanent");
  });
});

describe("closeStaleDeliveries: today's and later deliveries are not touched", () => {
  it.each([
    { status: "pending", attempts: 0, lastError: null },
    { status: "retry", attempts: 1, lastError: "503" },
    { status: "sending", attempts: 2, lastError: null },
  ] as const)("keeps today's $status as it is", async (state) => {
    const id = await deliveryIn("2028-08-10", state);
    const closed = await closeStaleDeliveries(testDb(), "2028-08-10");
    expect(Object.values(closed).flat()).not.toContain(id);
    expect(await stateOf(id)).toEqual(state);
  });

  it.each([
    { status: "pending", attempts: 0, lastError: null },
    { status: "retry", attempts: 1, lastError: "503" },
    { status: "sending", attempts: 2, lastError: null },
  ] as const)("keeps a future-dated $status as it is", async (state) => {
    const id = await deliveryIn("2028-08-21", state);
    const closed = await closeStaleDeliveries(testDb(), "2028-08-20");
    expect(Object.values(closed).flat()).not.toContain(id);
    expect(await stateOf(id)).toEqual(state);
  });

  it("closes yesterday's and keeps today's in the same run", async () => {
    const yesterday = await deliveryIn("2028-09-09", {
      status: "retry",
      attempts: 1,
      lastError: "500",
    });
    const today = await deliveryIn("2028-09-10", {
      status: "retry",
      attempts: 1,
      lastError: "500",
    });
    await closeStaleDeliveries(testDb(), "2028-09-10");
    expect((await stateOf(yesterday))?.status).toBe("failed_permanent");
    expect((await stateOf(today))?.status).toBe("retry");
  });
});

describe("closeStaleDeliveries: a malformed today", () => {
  it.each([
    ["2026-12-7", "no zero padding"],
    ["2026/12/07", "slashes"],
    ["2026-12-07T00:00:00Z", "a date-time"],
    ["2026-02-30", "a day the month does not have"],
    ["", "empty"],
  ])("rejects %j (%s) and writes nothing", async (today) => {
    // Rows that a wrong comparison would close: earlier, same-day and later than 2026-12-07.
    await deliveryIn("2026-12-06");
    await deliveryIn("2026-12-07", { status: "retry", attempts: 1, lastError: "500" });
    await deliveryIn("2026-12-08", { status: "sending", attempts: 1 });
    const before = await allDeliveries();

    const run = closeStaleDeliveries(testDb(), today);
    await expect(run).rejects.toBeInstanceOf(RangeError);
    // A fixed message: the input is not echoed.
    await expect(run).rejects.toThrow(/^today must be a JST date in YYYY-MM-DD form$/);

    expect(await allDeliveries()).toEqual(before);
  });
});
