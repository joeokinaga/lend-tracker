import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { contacts, loans, notificationDeliveries, notificationItems, users } from "../db/schema";
import { createContact, createDelivery, createItem, createLoan, testDb } from "../test/factories";
import {
  AT_9_00,
  AT_9_30,
  answer,
  DUE_YESTERDAY,
  fakeLine,
  linkedContact,
  loanDueYesterday,
  MONTHLY_LIMIT,
  people,
  RATE_LIMIT,
  resetAll,
  TODAY,
} from "../test/notification";
import { ensureDailyPlan } from "./daily-plan";
import {
  MAX_ATTEMPTS,
  QUOTA_FLOOR,
  SENDING_STALE_MS,
  sendTodaysDeliveries,
  settleFailure,
} from "./send";

const APP_URL = "https://liff.line.me/1234567890-abcdefgh";

type Line = ReturnType<typeof fakeLine>;
function send(line: Line, options: { now?: Date; isLastSlot?: boolean } = {}) {
  return sendTodaysDeliveries(testDb(), {
    now: options.now ?? AT_9_00,
    today: TODAY,
    isLastSlot: options.isLastSlot ?? false,
    fetchFn: line.fetchFn,
    accessToken: "test-token",
    appUrl: APP_URL,
  });
}
const deliveries = () =>
  testDb().select().from(notificationDeliveries).orderBy(notificationDeliveries.id);
const items = () => testDb().select().from(notificationItems);
const only = async () => {
  const [delivery] = await deliveries();
  if (!delivery) throw new Error("no delivery");
  return delivery;
};

/** A lender with a linked, consenting, friend counterpart and one loan, planned for today. */
async function plannedToBorrower() {
  const { lender, borrower } = await people();
  const contact = await linkedContact(lender.id, borrower.id);
  const loan = await loanDueYesterday(lender.id, contact.id, { amountYen: 3000 });
  await ensureDailyPlan(testDb(), TODAY);
  return { lender, borrower, contact, loan };
}
async function plannedToLender() {
  const { lender } = await people();
  const contact = await createContact(lender.id, { name: "転送先の相手" });
  const loan = await loanDueYesterday(lender.id, contact.id, { amountYen: 5000 });
  await ensureDailyPlan(testDb(), TODAY);
  return { lender, contact, loan };
}

beforeEach(resetAll);

describe("settleFailure: what is recorded when a push did not get through", () => {
  it.each([
    [{ kind: "http", status: 500 }, false, "retry", "500"],
    [{ kind: "http", status: 503 }, false, "retry", "503"],
    [{ kind: "http", status: 429 }, false, "retry", "429"],
    [{ kind: "http", status: 500 }, true, "failed_permanent", "500"],
    [{ kind: "http", status: 429 }, true, "failed_permanent", "429"],
    [{ kind: "http", status: 400 }, false, "failed_permanent", "400"],
    [{ kind: "http", status: 401 }, false, "failed_permanent", "401"],
    [{ kind: "http", status: 403 }, false, "failed_permanent", "403"],
    [{ kind: "http", status: 404 }, true, "failed_permanent", "404"],
    [{ kind: "transport", error: "timeout" }, false, "retry", "timeout"],
    [{ kind: "transport", error: "network_error" }, false, "retry", "network_error"],
    [{ kind: "transport", error: "timeout" }, true, "failed_permanent", "timeout"],
    [{ kind: "transport", error: "network_error" }, true, "failed_permanent", "network_error"],
    [{ kind: "quota" }, false, "skipped_quota", "429"],
    [{ kind: "quota" }, true, "skipped_quota", "429"],
  ] as const)("%j (final attempt: %s) -> %s, %s", (outcome, isFinal, status, lastError) => {
    expect(settleFailure(outcome, isFinal)).toEqual({ status, lastError });
  });
});

describe("sending: the message", () => {
  it("pushes the borrower message to the counterpart, with the delivery's Retry-Key and the app link", async () => {
    const { borrower } = await plannedToBorrower();
    const line = fakeLine();
    const summary = await send(line);
    const delivery = await only();

    expect(line.pushes).toHaveLength(1);
    expect(line.pushes[0]?.to).toBe(borrower.lineUserId);
    expect(line.pushes[0]?.retryKey).toBe(delivery.retryKey);
    expect(line.pushes[0]?.text).toContain("貸主テストさん");
    expect(line.pushes[0]?.text).toContain("3,000円");
    expect(line.pushes[0]?.text).toContain(APP_URL);
    expect(summary.sent).toEqual([delivery.id]);
  });

  it("pushes a forward message to the lender, with the contact's name and an invite link", async () => {
    const { lender } = await plannedToLender();
    const line = fakeLine();
    await send(line);
    expect(line.pushes[0]?.to).toBe(lender.lineUserId);
    expect(line.pushes[0]?.text).toContain("転送先の相手さん");
    expect(line.pushes[0]?.text).toContain("そのまま送れる文");
  });

  it("marks the delivery and its items sent, with the time, and no error", async () => {
    await plannedToBorrower();
    await send(fakeLine());
    expect(await only()).toMatchObject({
      status: "sent",
      attempts: 1,
      lastError: null,
      sentAt: AT_9_00.toISOString(),
    });
    expect((await items()).map((i) => i.status)).toEqual(["sent"]);
  });

  it("puts all of a person's loans into one message, and sends one push", async () => {
    const { lender } = await people();
    const contact = await createContact(lender.id, { name: "同じ相手" });
    await loanDueYesterday(lender.id, contact.id, { amountYen: 1000 });
    await loanDueYesterday(lender.id, contact.id, { amountYen: 2000 });
    await ensureDailyPlan(testDb(), TODAY);
    const line = fakeLine();
    await send(line);
    expect(line.pushes).toHaveLength(1);
    expect(line.pushes[0]?.text).toContain("合計：3,000円（2件）");
  });

  it("does nothing when there is nothing to send", async () => {
    const line = fakeLine();
    expect(await send(line)).toEqual({
      sent: [],
      retry: [],
      failedPermanent: [],
      skippedQuota: [],
      cancelled: [],
    });
    expect(line.fetchFn).not.toHaveBeenCalled(); // not even the quota
  });

  it("refuses a date that is not a real YYYY-MM-DD", async () => {
    await expect(
      sendTodaysDeliveries(testDb(), {
        now: AT_9_00,
        today: "2026-12-12T00:00:00Z",
        isLastSlot: false,
        fetchFn: fakeLine().fetchFn,
        accessToken: "t",
        appUrl: APP_URL,
      }),
    ).rejects.toThrow(RangeError);
  });

  it("leaves other days' deliveries alone", async () => {
    await plannedToBorrower();
    const line = fakeLine();
    await sendTodaysDeliveries(testDb(), {
      now: AT_9_00,
      today: "2026-12-13",
      isLastSlot: false,
      fetchFn: line.fetchFn,
      accessToken: "t",
      appUrl: APP_URL,
    });
    expect(line.pushes).toHaveLength(0);
    expect((await only()).status).toBe("pending");
  });
});

describe("sending: the answers", () => {
  it("treats 409 (the Retry-Key was already accepted) as sent", async () => {
    await plannedToBorrower();
    await send(
      fakeLine({ answers: [answer(409, { message: "The retry key is already accepted" })] }),
    );
    expect((await only()).status).toBe("sent");
    expect((await items())[0]?.status).toBe("sent");
  });

  it.each([500, 503, 429])(
    "keeps a %i for the next Cron, and keeps the items planned",
    async (status) => {
      await plannedToBorrower();
      const line = fakeLine({ answers: [status === 429 ? RATE_LIMIT() : answer(status)] });
      const summary = await send(line);
      expect(await only()).toMatchObject({
        status: "retry",
        attempts: 1,
        lastError: String(status),
        sentAt: null,
      });
      expect((await items())[0]?.status).toBe("planned");
      expect(summary.retry).toHaveLength(1);
    },
  );

  it.each([["no answer", new TypeError("fetch failed"), "network_error"]])(
    "keeps %s for the next Cron",
    async (_name, error, code) => {
      await plannedToBorrower();
      await send(fakeLine({ answers: [error] }));
      expect(await only()).toMatchObject({ status: "retry", lastError: code });
    },
  );

  it.each([400, 401, 403, 404])("gives up at once on %i, whatever the time", async (status) => {
    await plannedToBorrower();
    const summary = await send(fakeLine({ answers: [answer(status)] }));
    expect(await only()).toMatchObject({
      status: "failed_permanent",
      attempts: 1,
      lastError: String(status),
    });
    expect(summary.failedPermanent).toHaveLength(1);
    expect((await items())[0]?.status).toBe("planned");
  });

  it("makes a retryable failure final at the last Cron", async () => {
    await plannedToBorrower();
    await send(fakeLine({ answers: [answer(500)] }), { isLastSlot: true });
    expect(await only()).toMatchObject({ status: "failed_permanent", lastError: "500" });
  });

  it("makes a retryable failure final on the third attempt", async () => {
    await plannedToBorrower();
    await testDb()
      .update(notificationDeliveries)
      .set({ status: "retry", attempts: MAX_ATTEMPTS - 1 });
    await send(fakeLine({ answers: [answer(500)] }));
    expect(await only()).toMatchObject({ status: "failed_permanent", attempts: MAX_ATTEMPTS });
  });

  it("stops for the month on a monthly-limit 429, and does not try the others", async () => {
    const { lender } = await people();
    for (const name of ["一人目", "二人目", "三人目"]) {
      const other = await createContact(lender.id, { name });
      await loanDueYesterday(lender.id, other.id);
    }
    // Three loans for one recipient make one delivery: give the others their own lenders.
    const { lender: second } = await people();
    const { lender: third } = await people();
    for (const owner of [second, third]) {
      await loanDueYesterday(owner.id, (await createContact(owner.id)).id);
    }
    await ensureDailyPlan(testDb(), TODAY);
    const line = fakeLine({ answers: [MONTHLY_LIMIT()] });
    const summary = await send(line);
    expect(line.pushes).toHaveLength(1); // the first push found the limit; the rest were not tried
    expect(summary.skippedQuota).toHaveLength(3);
    const states = (await deliveries()).map((d) => d.status);
    expect(states).toEqual(["skipped_quota", "skipped_quota", "skipped_quota"]);
  });

  it("records the first delivery's monthly limit as 429, the rest as quota_low", async () => {
    const { lender } = await people();
    const { lender: second } = await people();
    await loanDueYesterday(lender.id, (await createContact(lender.id)).id);
    await loanDueYesterday(second.id, (await createContact(second.id)).id);
    await ensureDailyPlan(testDb(), TODAY);
    await send(fakeLine({ answers: [MONTHLY_LIMIT()] }));
    expect((await deliveries()).map((d) => d.lastError).sort()).toEqual(["429", "quota_low"]);
  });
});

describe("sending: the quota", () => {
  it("does not send when the month has no more than 5 left", async () => {
    expect(QUOTA_FLOOR).toBe(5);
    await plannedToBorrower();
    const line = fakeLine({ quota: { limit: 200, used: 195 } });
    const summary = await send(line);
    expect(line.pushes).toHaveLength(0);
    expect(await only()).toMatchObject({
      status: "skipped_quota",
      attempts: 0,
      lastError: "quota_low",
    });
    expect(summary.skippedQuota).toHaveLength(1);
  });

  it("sends when 6 are left", async () => {
    await plannedToBorrower();
    const line = fakeLine({ quota: { limit: 200, used: 194 } });
    await send(line);
    expect(line.pushes).toHaveLength(1);
  });

  it("counts down as it sends, so it stops before the floor is passed", async () => {
    const lenders = [];
    for (let i = 0; i < 3; i += 1) {
      const { lender } = await people();
      await loanDueYesterday(lender.id, (await createContact(lender.id)).id);
      lenders.push(lender);
    }
    await ensureDailyPlan(testDb(), TODAY);
    const line = fakeLine({ quota: { limit: 200, used: 193 } }); // 7 left
    const summary = await send(line);
    expect(line.pushes).toHaveLength(2); // 7 -> 6 -> 5: the third is below the floor
    expect(summary.sent).toHaveLength(2);
    expect(summary.skippedQuota).toHaveLength(1);
  });

  it.each([
    ["a plan with no limit figure", "none"],
    ["a quota call that fails", "fails"],
  ] as const)(
    "sends anyway with %s (the push itself says if the limit is reached)",
    async (_name, quota) => {
      await plannedToBorrower();
      const line = fakeLine({ quota });
      await send(line);
      expect(line.pushes).toHaveLength(1);
    },
  );
});

describe("sending: the check right before", () => {
  it("cancels when the loan was returned after the plan", async () => {
    const { loan } = await plannedToBorrower();
    await testDb()
      .update(loans)
      .set({ returnedAt: "2026-12-12T00:00:00.000Z" })
      .where(eq(loans.id, loan.id));
    const line = fakeLine();
    const summary = await send(line);
    expect(line.pushes).toHaveLength(0);
    expect(await only()).toMatchObject({ status: "cancelled", attempts: 0 });
    expect((await items())[0]?.status).toBe("cancelled");
    expect(summary.cancelled).toHaveLength(1);
  });

  it("cancels when the due date changed", async () => {
    const { loan } = await plannedToBorrower();
    await testDb().update(loans).set({ dueOn: "2026-12-25" }).where(eq(loans.id, loan.id));
    const line = fakeLine();
    await send(line);
    expect(line.pushes).toHaveLength(0);
    expect((await only()).status).toBe("cancelled");
  });

  it("cancels when the loan was deleted (nothing is left to send)", async () => {
    const { loan } = await plannedToBorrower();
    await testDb().delete(loans).where(eq(loans.id, loan.id));
    const line = fakeLine();
    await send(line);
    expect(line.pushes).toHaveLength(0);
    expect((await only()).status).toBe("cancelled");
  });

  it.each([
    ["muted", { mutedAt: "2026-12-12T00:10:00.000Z" }],
    ["withdrew consent", { consentedAt: null }],
    ["unlinked", { linkedUserId: null, linkedAt: null, consentedAt: null }],
  ])("cancels when the counterpart %s after the plan", async (_name, change) => {
    const { contact } = await plannedToBorrower();
    await testDb().update(contacts).set(change).where(eq(contacts.id, contact.id));
    const line = fakeLine();
    await send(line);
    expect(line.pushes).toHaveLength(0);
    expect((await only()).status).toBe("cancelled");
  });

  it("cancels when the recipient stopped being a friend", async () => {
    const { borrower } = await plannedToBorrower();
    await testDb().update(users).set({ isFriend: false }).where(eq(users.id, borrower.id));
    const line = fakeLine();
    await send(line);
    expect(line.pushes).toHaveLength(0);
    expect((await only()).status).toBe("cancelled");
  });

  it("cancels a message to a lender who is not a friend of the official account", async () => {
    const { lender } = await plannedToLender();
    await testDb().update(users).set({ isFriend: false }).where(eq(users.id, lender.id));
    const line = fakeLine();
    await send(line);
    expect(line.pushes).toHaveLength(0);
    expect((await only()).status).toBe("cancelled");
  });

  it("sends only what is still true, and records the rest as cancelled", async () => {
    const { lender } = await people();
    const contact = await createContact(lender.id, { name: "二件の相手" });
    const kept = await loanDueYesterday(lender.id, contact.id, { amountYen: 1111 });
    const returned = await loanDueYesterday(lender.id, contact.id, { amountYen: 2222 });
    await ensureDailyPlan(testDb(), TODAY);
    await testDb()
      .update(loans)
      .set({ returnedAt: "2026-12-12T00:00:00.000Z" })
      .where(eq(loans.id, returned.id));
    const line = fakeLine();
    await send(line);
    expect(line.pushes[0]?.text).toContain("1,111円");
    expect(line.pushes[0]?.text).not.toContain("2,222円");
    expect(line.pushes[0]?.text).toContain("（1件）");
    const byLoan = Object.fromEntries((await items()).map((i) => [i.loanId, i.status]));
    expect(byLoan).toEqual({ [kept.id]: "sent", [returned.id]: "cancelled" });
    expect((await only()).status).toBe("sent");
  });

  it("does not count a cancelled delivery as an attempt or against the quota", async () => {
    const { loan } = await plannedToBorrower();
    await testDb()
      .update(loans)
      .set({ returnedAt: "2026-12-12T00:00:00.000Z" })
      .where(eq(loans.id, loan.id));
    const line = fakeLine({ quota: { limit: 200, used: 195 } });
    const summary = await send(line);
    expect(summary.cancelled).toHaveLength(1);
    expect(summary.skippedQuota).toHaveLength(0);
  });
});

describe("sending: the text", () => {
  it("lists what the user owes before what is owed to them", async () => {
    const { lender } = await people();
    const owed = await createContact(lender.id, { name: "貸した相手" });
    const owing = await createContact(lender.id, { name: "借りた相手" });
    await loanDueYesterday(lender.id, owed.id, { amountYen: 1111 });
    await loanDueYesterday(lender.id, owing.id, { amountYen: 2222, direction: "borrowed" });
    await ensureDailyPlan(testDb(), TODAY);
    const line = fakeLine();
    await send(line);
    const text = line.pushes[0]?.text ?? "";
    expect(text.indexOf("借りた相手")).toBeGreaterThan(-1);
    expect(text.indexOf("借りた相手")).toBeLessThan(text.indexOf("貸した相手"));
  });

  it("does not repeat an item that was already cancelled or sent when a delivery is tried again", async () => {
    const { lender } = await people();
    const contact = await createContact(lender.id, { name: "二件の相手" });
    await loanDueYesterday(lender.id, contact.id, { amountYen: 1111 });
    await loanDueYesterday(lender.id, contact.id, { amountYen: 2222 });
    await ensureDailyPlan(testDb(), TODAY);
    const [first] = await items();
    await testDb()
      .update(notificationItems)
      .set({ status: "cancelled" })
      .where(eq(notificationItems.id, first?.id ?? ""));
    await testDb().update(notificationDeliveries).set({ status: "retry", attempts: 1 });
    const line = fakeLine();
    await send(line, { now: AT_9_30 });
    expect(line.pushes[0]?.text).toContain("（1件）");
    expect(line.pushes[0]?.text).not.toContain("3,333円");
  });

  it("cancels a planned item that has no amount (it is not a money loan)", async () => {
    const { lender } = await people();
    const contact = await createContact(lender.id);
    const delivery = await createDelivery(lender.id, TODAY);
    const itemLoan = await createLoan(lender.id, contact.id, {
      kind: "item",
      itemName: "傘",
      amountYen: null,
      dueOn: DUE_YESTERDAY,
    });
    await createItem(delivery.id, itemLoan.id, {
      dueOn: DUE_YESTERDAY,
      dayOffset: 1,
      audience: "forward",
    });
    const line = fakeLine();
    await send(line);
    expect(line.pushes).toHaveLength(0);
    expect((await only()).status).toBe("cancelled");
  });
});

describe("sending: sending again, and not twice", () => {
  it("resends a delivery in retry with the same Retry-Key and the same text, and ends as sent", async () => {
    await plannedToBorrower();
    const first = fakeLine({ answers: [answer(500)] });
    await send(first);
    const second = fakeLine({ answers: [answer(409)] });
    await send(second, { now: AT_9_30 });
    expect(second.pushes[0]?.retryKey).toBe(first.pushes[0]?.retryKey);
    expect(second.pushes[0]?.text).toBe(first.pushes[0]?.text);
    expect(await only()).toMatchObject({ status: "sent", attempts: 2, lastError: null });
  });

  it("never sends a delivery that is already sent, cancelled, failed or skipped", async () => {
    for (const status of ["sent", "cancelled", "failed_permanent", "skipped_quota"] as const) {
      await resetAll();
      await plannedToBorrower();
      await testDb().update(notificationDeliveries).set({ status });
      const line = fakeLine();
      await send(line);
      expect(line.pushes, status).toHaveLength(0);
      expect((await only()).status).toBe(status);
    }
  });

  it("tries at most three times a day: a second retry is sent, a third is not", async () => {
    expect(MAX_ATTEMPTS).toBe(3);
    await plannedToBorrower();
    await testDb().update(notificationDeliveries).set({ status: "retry", attempts: 2 });
    const line = fakeLine();
    await send(line);
    expect(line.pushes).toHaveLength(1);
    await testDb().update(notificationDeliveries).set({ status: "retry", attempts: 3 });
    await send(line);
    expect(line.pushes).toHaveLength(1);
  });

  it("does not touch a delivery another Cron is sending right now", async () => {
    await plannedToBorrower();
    await testDb().update(notificationDeliveries).set({ status: "sending", attempts: 1 });
    const line = fakeLine();
    await send(line, { now: new Date(Date.now() + 1000) });
    expect(line.pushes).toHaveLength(0);
    expect((await only()).status).toBe("sending");
  });

  it("takes over a delivery left in sending by a Worker that stopped, with the same Retry-Key", async () => {
    await plannedToBorrower();
    const stoppedAt = new Date(AT_9_00.getTime() - SENDING_STALE_MS - 60_000).toISOString();
    await testDb()
      .update(notificationDeliveries)
      .set({ status: "sending", attempts: 1, updatedAt: stoppedAt });
    const before = await only();
    const line = fakeLine({ answers: [answer(409)] });
    await send(line);
    expect(line.pushes[0]?.retryKey).toBe(before.retryKey);
    expect(await only()).toMatchObject({ status: "sent", attempts: 2 });
  });

  it("does not take over a delivery that has used up its attempts", async () => {
    await plannedToBorrower();
    const stoppedAt = new Date(AT_9_00.getTime() - SENDING_STALE_MS - 60_000).toISOString();
    await testDb()
      .update(notificationDeliveries)
      .set({ status: "sending", attempts: MAX_ATTEMPTS, updatedAt: stoppedAt });
    const line = fakeLine();
    await send(line);
    expect(line.pushes).toHaveLength(0);
  });

  it("sends once when two Crons run at the same moment", async () => {
    await plannedToBorrower();
    const line = fakeLine();
    await Promise.all([send(line), send(line)]);
    expect(line.pushes).toHaveLength(1);
    expect((await only()).attempts).toBe(1);
  });
});

describe("sending: what is kept out of the delivery record", () => {
  it("records only a status code or a fixed word as the error, never a body or a name", async () => {
    await plannedToBorrower();
    await send(fakeLine({ answers: [answer(500, { message: "借主テスト U-test-1 貸主テスト" })] }));
    const delivery = await only();
    expect(delivery.lastError).toBe("500");
    expect(JSON.stringify(delivery)).not.toMatch(/借主|貸主|U-test/);
  });

  it("uses the due date written in the item, not the loan's current one, for the message", async () => {
    const { loan } = await plannedToBorrower();
    // Same date, so the check passes; the text must show the planned date.
    await testDb().update(loans).set({ memo: "メモは文面に入らない" }).where(eq(loans.id, loan.id));
    const line = fakeLine();
    await send(line);
    expect(line.pushes[0]?.text).toContain(
      `${Number(DUE_YESTERDAY.slice(5, 7))}月${Number(DUE_YESTERDAY.slice(8))}日`,
    );
    expect(line.pushes[0]?.text).not.toContain("メモは文面に入らない");
  });
});
