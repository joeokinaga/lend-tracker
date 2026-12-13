import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { notificationDeliveries, notificationItems, notificationRuns } from "../db/schema";
import {
  createContact,
  createDelivery,
  createItem,
  createLoan,
  createUser,
  testDb,
} from "../test/factories";
import {
  DUE_YESTERDAY,
  linkedContact,
  loanDueYesterday,
  people,
  resetAll,
  TODAY,
} from "../test/notification";
import { ensureDailyPlan } from "./daily-plan";

const deliveries = () => testDb().select().from(notificationDeliveries);
const items = () => testDb().select().from(notificationItems);
const runs = () => testDb().select().from(notificationRuns);

beforeEach(resetAll);

describe("ensureDailyPlan: who gets what", () => {
  it("sends the lender a forward message for a loan to someone who has not linked", async () => {
    const { lender } = await people();
    const contact = await createContact(lender.id);
    const loan = await loanDueYesterday(lender.id, contact.id);

    expect(await ensureDailyPlan(testDb(), TODAY)).toEqual({
      created: true,
      deliveries: 1,
      items: 1,
    });
    const [delivery] = await deliveries();
    expect(delivery).toMatchObject({
      recipientUserId: lender.id,
      jstDate: TODAY,
      status: "pending",
      attempts: 0,
    });
    expect(delivery?.retryKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(await items()).toMatchObject([
      {
        deliveryId: delivery?.id,
        loanId: loan.id,
        dueOn: DUE_YESTERDAY,
        dayOffset: 1,
        audience: "forward",
        status: "planned",
      },
    ]);
  });

  it("sends the counterpart a borrower message when they linked, agreed, and are a friend", async () => {
    const { lender, borrower } = await people();
    const contact = await linkedContact(lender.id, borrower.id);
    await loanDueYesterday(lender.id, contact.id);
    await ensureDailyPlan(testDb(), TODAY);
    const [delivery] = await deliveries();
    expect(delivery?.recipientUserId).toBe(borrower.id);
    expect((await items())[0]?.audience).toBe("borrower");
  });

  it.each([
    ["muted", { mutedAt: "2026-12-10T00:00:00.000Z" }],
    ["without consent", { consentedAt: null }],
  ])("falls back to the lender when the counterpart is %s", async (_name, overrides) => {
    const { lender, borrower } = await people();
    const contact = await linkedContact(lender.id, borrower.id, overrides);
    await loanDueYesterday(lender.id, contact.id);
    await ensureDailyPlan(testDb(), TODAY);
    expect((await deliveries())[0]?.recipientUserId).toBe(lender.id);
    expect((await items())[0]?.audience).toBe("forward");
  });

  it("falls back to the lender when the counterpart is not a friend", async () => {
    const { lender } = await people();
    const stranger = await createUser({ isFriend: false });
    const contact = await linkedContact(lender.id, stranger.id);
    await loanDueYesterday(lender.id, contact.id);
    await ensureDailyPlan(testDb(), TODAY);
    expect((await deliveries())[0]?.recipientUserId).toBe(lender.id);
  });

  it("tells the user themselves about a loan they borrowed", async () => {
    const { lender } = await people();
    const contact = await createContact(lender.id);
    await loanDueYesterday(lender.id, contact.id, { direction: "borrowed" });
    await ensureDailyPlan(testDb(), TODAY);
    expect((await deliveries())[0]?.recipientUserId).toBe(lender.id);
    expect((await items())[0]?.audience).toBe("self");
  });

  it("makes one delivery per recipient however many loans, and one per recipient", async () => {
    const { lender, borrower } = await people();
    const linked = await linkedContact(lender.id, borrower.id);
    const other = await createContact(lender.id);
    await loanDueYesterday(lender.id, linked.id, { amountYen: 1000 });
    await loanDueYesterday(lender.id, linked.id, { amountYen: 2000 });
    await loanDueYesterday(lender.id, other.id, { amountYen: 3000 });
    await loanDueYesterday(lender.id, other.id, { amountYen: 4000, direction: "borrowed" });

    expect(await ensureDailyPlan(testDb(), TODAY)).toEqual({
      created: true,
      deliveries: 2,
      items: 4,
    });
    const all = await deliveries();
    expect(all.map((d) => d.recipientUserId).sort()).toEqual([borrower.id, lender.id].sort());
    const toLender = all.find((d) => d.recipientUserId === lender.id);
    const lenderItems = (await items()).filter((i) => i.deliveryId === toLender?.id);
    expect(lenderItems.map((i) => i.audience).sort()).toEqual(["forward", "self"]);
  });

  it("plans more items than fit in one statement", async () => {
    const { lender } = await people();
    const contact = await createContact(lender.id);
    for (let i = 0; i < 23; i += 1) await loanDueYesterday(lender.id, contact.id);
    expect(await ensureDailyPlan(testDb(), TODAY)).toEqual({
      created: true,
      deliveries: 1,
      items: 23,
    });
    expect(await items()).toHaveLength(23);
  });
});

describe("ensureDailyPlan: what is left out", () => {
  it("leaves out returned loans, loans without a due date, and days that are not notify days", async () => {
    const { lender } = await people();
    const contact = await createContact(lender.id);
    await loanDueYesterday(lender.id, contact.id, { returnedAt: "2026-12-11T00:00:00.000Z" });
    await loanDueYesterday(lender.id, contact.id, { dueOn: null });
    await createLoan(lender.id, contact.id, { dueOn: "2026-12-10" }); // 2 days overdue
    await createLoan(lender.id, contact.id, { dueOn: "2026-12-12" }); // due today
    await createLoan(lender.id, contact.id, { dueOn: "2026-12-14" }); // due in 2 days
    expect(await ensureDailyPlan(testDb(), TODAY)).toEqual({
      created: true,
      deliveries: 0,
      items: 0,
    });
    expect(await deliveries()).toHaveLength(0);
  });

  it.each([
    ["the day before", "2026-12-13"],
    ["3 days after", "2026-12-09"],
    ["7 days after", "2026-12-05"],
    ["14 days after", "2026-11-28"],
  ])("includes a loan due %s (%s)", async (_name, dueOn) => {
    const { lender } = await people();
    const contact = await createContact(lender.id);
    await createLoan(lender.id, contact.id, { dueOn, lentOn: "2026-11-01" });
    expect((await ensureDailyPlan(testDb(), TODAY)).created).toBe(true);
    expect(await items()).toHaveLength(1);
  });

  it("does not repeat a (loan, due date, day) that was planned on another day", async () => {
    const { lender } = await people();
    const contact = await createContact(lender.id);
    const loan = await loanDueYesterday(lender.id, contact.id);
    const earlier = await createDelivery(lender.id, "2026-12-01");
    await createItem(earlier.id, loan.id, { dueOn: DUE_YESTERDAY, dayOffset: 1 });
    expect(await ensureDailyPlan(testDb(), TODAY)).toEqual({
      created: true,
      deliveries: 0,
      items: 0,
    });
  });

  it("plans again for a loan whose due date moved (a new due date is a new item)", async () => {
    const { lender } = await people();
    const contact = await createContact(lender.id);
    const loan = await loanDueYesterday(lender.id, contact.id);
    const earlier = await createDelivery(lender.id, "2026-12-01");
    await createItem(earlier.id, loan.id, { dueOn: "2026-11-20", dayOffset: 1 });
    expect(await ensureDailyPlan(testDb(), TODAY)).toMatchObject({ created: true, items: 1 });
  });
});

describe("ensureDailyPlan: once a day", () => {
  it("fixes the plan: a second call changes nothing", async () => {
    const { lender } = await people();
    const contact = await createContact(lender.id);
    await loanDueYesterday(lender.id, contact.id);
    await ensureDailyPlan(testDb(), TODAY);
    const before = { d: await deliveries(), i: await items() };
    expect(await ensureDailyPlan(testDb(), TODAY)).toEqual({ created: false });
    expect({ d: await deliveries(), i: await items() }).toEqual(before);
    expect(await runs()).toHaveLength(1);
  });

  it("leaves out a loan added after the plan was fixed", async () => {
    const { lender } = await people();
    const contact = await createContact(lender.id);
    await loanDueYesterday(lender.id, contact.id);
    await ensureDailyPlan(testDb(), TODAY);
    await loanDueYesterday(lender.id, contact.id, { amountYen: 9999 });
    expect(await ensureDailyPlan(testDb(), TODAY)).toEqual({ created: false });
    expect(await items()).toHaveLength(1);
  });

  it("fixes an empty day too, so that a later call cannot add a plan", async () => {
    expect(await ensureDailyPlan(testDb(), TODAY)).toEqual({
      created: true,
      deliveries: 0,
      items: 0,
    });
    expect(await runs()).toMatchObject([{ jstDate: TODAY }]);
    const { lender } = await people();
    const contact = await createContact(lender.id);
    await loanDueYesterday(lender.id, contact.id);
    expect(await ensureDailyPlan(testDb(), TODAY)).toEqual({ created: false });
    expect(await deliveries()).toHaveLength(0);
  });

  it("stores one plan when two Crons run at the same moment", async () => {
    const { lender } = await people();
    const contact = await createContact(lender.id);
    await loanDueYesterday(lender.id, contact.id);
    const results = await Promise.all([
      ensureDailyPlan(testDb(), TODAY),
      ensureDailyPlan(testDb(), TODAY),
    ]);
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(await deliveries()).toHaveLength(1);
    expect(await items()).toHaveLength(1);
    expect(await runs()).toHaveLength(1);
  });

  it("plans each date separately", async () => {
    const { lender } = await people();
    const contact = await createContact(lender.id);
    await loanDueYesterday(lender.id, contact.id);
    await ensureDailyPlan(testDb(), TODAY);
    // The next day the same loan is 2 days overdue: not a notify day, but the plan is its own.
    expect(await ensureDailyPlan(testDb(), "2026-12-13")).toEqual({
      created: true,
      deliveries: 0,
      items: 0,
    });
    expect(await runs()).toHaveLength(2);
  });

  it.each(["", "2026-12-7", "2026-12-12T00:00:00Z", "2026-13-01", "today"])(
    "refuses a date that is not a real YYYY-MM-DD (%j) and writes nothing",
    async (today) => {
      const { lender } = await people();
      const contact = await createContact(lender.id);
      await loanDueYesterday(lender.id, contact.id);
      await expect(ensureDailyPlan(testDb(), today)).rejects.toThrow(RangeError);
      expect(await runs()).toHaveLength(0);
      expect(await deliveries()).toHaveLength(0);
    },
  );
});

it("deletes the plan of a user together with the user (退会)", async () => {
  const { lender } = await people();
  const contact = await createContact(lender.id);
  const loan = await loanDueYesterday(lender.id, contact.id);
  await ensureDailyPlan(testDb(), TODAY);
  await resetAll();
  expect(await deliveries()).toHaveLength(0);
  expect(await items()).toHaveLength(0);
  expect(
    await testDb().select().from(notificationItems).where(eq(notificationItems.loanId, loan.id)),
  ).toHaveLength(0);
});
