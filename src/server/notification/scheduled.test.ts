import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CRON_SLOTS } from "../../shared/notification/cron-slots";
import { notificationDeliveries, notificationItems, notificationRuns } from "../db/schema";
import { createContact, testDb } from "../test/factories";
import {
  AT_9_00,
  AT_9_30,
  AT_10_30,
  answer,
  captureConsole,
  fakeLine,
  linkedContact,
  loanDueYesterday,
  people,
  resetAll,
  TODAY,
} from "../test/notification";
import { runScheduled, type ScheduledEnv } from "./scheduled";

const FIRST = "0 0 * * *";
const SECOND = "30 0 * * *";
const LAST = "30 1 * * *";
const settings: ScheduledEnv = {
  DB: env.DB,
  LINE_CHANNEL_ACCESS_TOKEN: "test-token",
  LIFF_ID: "1234567890-abcdefgh",
};

const deliveries = () => testDb().select().from(notificationDeliveries);
const items = () => testDb().select().from(notificationItems);
const run = (
  cron: string,
  now: Date,
  line: ReturnType<typeof fakeLine>,
  e: ScheduledEnv = settings,
) => runScheduled(cron, e, now, line.fetchFn);

async function oneLoanToBorrower() {
  const { lender, borrower } = await people();
  const contact = await linkedContact(lender.id, borrower.id);
  const loan = await loanDueYesterday(lender.id, contact.id);
  return { lender, borrower, contact, loan };
}

let logged: string[];
beforeEach(async () => {
  await resetAll();
  vi.restoreAllMocks();
  logged = captureConsole();
});

describe("the schedule", () => {
  it("knows exactly the three daily Crons: 9:00, 9:30 and 10:30 in Japan", () => {
    expect(CRON_SLOTS).toEqual({
      "0 0 * * *": "first",
      "30 0 * * *": "second",
      "30 1 * * *": "last",
    });
  });

  it("refuses a schedule it does not know, and does nothing", async () => {
    await oneLoanToBorrower();
    const line = fakeLine();
    await expect(run("0 5 * * *", AT_9_00, line)).rejects.toThrow("unknown schedule");
    expect(await testDb().select().from(notificationRuns)).toHaveLength(0);
    expect(line.fetchFn).not.toHaveBeenCalled();
  });

  it.each([
    ["no access token", { LINE_CHANNEL_ACCESS_TOKEN: undefined }],
    ["a blank access token", { LINE_CHANNEL_ACCESS_TOKEN: "  " }],
    ["no LIFF ID", { LIFF_ID: undefined }],
    ["a blank LIFF ID", { LIFF_ID: "" }],
  ])("with %s it does nothing at all, not even the plan", async (_name, change) => {
    await oneLoanToBorrower();
    const line = fakeLine();
    await expect(run(FIRST, AT_9_00, line, { ...settings, ...change })).rejects.toThrow("missing");
    expect(await testDb().select().from(notificationRuns)).toHaveLength(0);
    expect(await deliveries()).toHaveLength(0);
    expect(line.fetchFn).not.toHaveBeenCalled();
  });
});

describe("a normal day", () => {
  it("9:00 makes the plan and sends; 9:30 and 10:30 send nothing more", async () => {
    const { borrower } = await oneLoanToBorrower();
    const line = fakeLine();
    await run(FIRST, AT_9_00, line);
    expect(line.pushes).toHaveLength(1);
    expect(line.pushes[0]?.to).toBe(borrower.lineUserId);
    await run(SECOND, AT_9_30, line);
    await run(LAST, AT_10_30, line);
    expect(line.pushes).toHaveLength(1);
    expect(await deliveries()).toMatchObject([{ status: "sent", attempts: 1 }]);
  });

  it("uses the date in Japan: 9:00 JST is still the day before in UTC", async () => {
    await oneLoanToBorrower();
    await run(FIRST, new Date("2026-12-12T00:00:00Z"), fakeLine());
    expect((await deliveries())[0]?.jstDate).toBe(TODAY);
  });

  it("takes the date in Japan from the time the Cron was due, even late at night in UTC", async () => {
    await oneLoanToBorrower();
    // 2026-12-11 20:00 UTC is 2026-12-12 05:00 in Japan.
    await run(FIRST, new Date("2026-12-11T20:00:00Z"), fakeLine());
    expect((await deliveries())[0]?.jstDate).toBe(TODAY);
    expect((await testDb().select().from(notificationRuns))[0]?.jstDate).toBe(TODAY);
  });

  it("links the app in the message with the LIFF ID", async () => {
    await oneLoanToBorrower();
    const line = fakeLine();
    await run(FIRST, AT_9_00, line);
    expect(line.pushes[0]?.text).toContain("https://liff.line.me/1234567890-abcdefgh");
  });
});

describe("a day with failures", () => {
  it("sends again at 9:30 with the same Retry-Key after a 500 at 9:00, then stops", async () => {
    await oneLoanToBorrower();
    const line = fakeLine({ answers: [answer(500)] });
    await run(FIRST, AT_9_00, line);
    expect((await deliveries())[0]?.status).toBe("retry");
    await run(SECOND, AT_9_30, line);
    expect(line.pushes).toHaveLength(2);
    expect(line.pushes[1]?.retryKey).toBe(line.pushes[0]?.retryKey);
    expect(line.pushes[1]?.text).toBe(line.pushes[0]?.text);
    await run(LAST, AT_10_30, line);
    expect(line.pushes).toHaveLength(2);
    expect(await deliveries()).toMatchObject([{ status: "sent", attempts: 2 }]);
  });

  it("gives up after three failures: nothing is left in retry after 10:30", async () => {
    await oneLoanToBorrower();
    const line = fakeLine({ answers: [answer(500), answer(500), answer(500)] });
    await run(FIRST, AT_9_00, line);
    await run(SECOND, AT_9_30, line);
    await run(LAST, AT_10_30, line);
    expect(line.pushes).toHaveLength(3);
    expect(await deliveries()).toMatchObject([
      { status: "failed_permanent", attempts: 3, lastError: "500" },
    ]);
    expect((await items())[0]?.status).toBe("planned");
  });

  it("makes 10:30's retryable failure final even on the second attempt", async () => {
    await oneLoanToBorrower();
    const line = fakeLine({ answers: [new TypeError("no network"), new TypeError("no network")] });
    await run(SECOND, AT_9_30, line); // 9:00 did not run: this one makes the plan and sends
    await run(LAST, AT_10_30, line);
    expect(await deliveries()).toMatchObject([
      { status: "failed_permanent", attempts: 2, lastError: "network_error" },
    ]);
  });

  it("makes the plan at 9:30 when 9:00 never ran, and sends it", async () => {
    await oneLoanToBorrower();
    const line = fakeLine();
    await run(SECOND, AT_9_30, line);
    expect(line.pushes).toHaveLength(1);
    expect(await testDb().select().from(notificationRuns)).toHaveLength(1);
  });

  it("makes the plan at 10:30 when 9:00 and 9:30 never ran, and sends it once", async () => {
    await oneLoanToBorrower();
    const line = fakeLine();
    await run(LAST, AT_10_30, line);
    expect(line.pushes).toHaveLength(1);
  });

  it("does not add a loan registered after the 9:00 plan to 9:30's run", async () => {
    const { lender } = await people();
    const first = await createContact(lender.id, { name: "朝の相手" });
    await loanDueYesterday(lender.id, first.id);
    const line = fakeLine({ answers: [answer(500)] });
    await run(FIRST, AT_9_00, line);
    const late = await createContact(lender.id, { name: "遅れた相手" });
    await loanDueYesterday(lender.id, late.id, { amountYen: 7777 });
    await run(SECOND, AT_9_30, line);
    expect(line.pushes).toHaveLength(2);
    expect(line.pushes[1]?.text).not.toContain("7,777円");
    expect(await items()).toHaveLength(1);
  });

  it("counts a loan returned after the plan as not sent, and does not push it", async () => {
    const { loan } = await oneLoanToBorrower();
    const line = fakeLine({ answers: [answer(500)] });
    await run(FIRST, AT_9_00, line);
    const { loans } = await import("../db/schema");
    const { eq } = await import("drizzle-orm");
    await testDb()
      .update(loans)
      .set({ returnedAt: "2026-12-12T00:20:00.000Z" })
      .where(eq(loans.id, loan.id));
    await run(SECOND, AT_9_30, line);
    expect(line.pushes).toHaveLength(1); // only the failed 9:00 push
    expect(await deliveries()).toMatchObject([{ status: "cancelled" }]);
  });
});

describe("the next day", () => {
  it("closes yesterday's unfinished delivery without sending it again", async () => {
    await oneLoanToBorrower();
    const line = fakeLine({ answers: [answer(500)] });
    await run(FIRST, AT_9_00, line);
    // 10:30 never ran: yesterday's delivery is still in retry.
    const tomorrow = new Date("2026-12-13T00:00:00Z");
    await run(FIRST, tomorrow, line);
    expect(line.pushes).toHaveLength(1);
    expect(await deliveries()).toMatchObject([{ status: "failed_permanent", lastError: "500" }]);
  });

  it("marks a delivery stopped mid-send as an unknown result, and does not resend it", async () => {
    await oneLoanToBorrower();
    await run(FIRST, AT_9_00, fakeLine());
    await testDb().update(notificationDeliveries).set({ status: "sending", attempts: 1 });
    const line = fakeLine();
    await run(FIRST, new Date("2026-12-13T00:00:00Z"), line);
    expect(line.pushes).toHaveLength(0);
    expect(await deliveries()).toMatchObject([
      { status: "failed_permanent", lastError: "result_unknown" },
    ]);
  });

  it("does not notify the same loan and day again", async () => {
    await oneLoanToBorrower();
    const line = fakeLine();
    await run(FIRST, AT_9_00, line);
    await run(FIRST, new Date("2026-12-13T00:00:00Z"), line); // 2 days overdue: not a notify day
    await run(FIRST, new Date("2026-12-14T00:00:00Z"), line); // 3 days overdue: a notify day
    expect(line.pushes).toHaveLength(2);
    expect((await items()).map((i) => i.dayOffset).sort()).toEqual([1, 3]);
  });
});

describe("the log", () => {
  it("has counts and delivery IDs, and no name, LINE ID, amount or message text", async () => {
    const { lender, borrower } = await oneLoanToBorrower();
    await run(FIRST, AT_9_00, fakeLine());
    const log = logged.join("\n");
    expect(log).toContain("plan made: 1 deliveries, 1 items");
    expect(log).toContain("sent 1");
    expect(log).toContain((await deliveries())[0]?.id ?? "no-id");
    for (const secret of [
      lender.displayName,
      borrower.displayName,
      lender.lineUserId,
      borrower.lineUserId,
      "連携済みの相手",
      "3000",
      "3,000",
      "test-token",
      "1234567890-abcdefgh",
      "返却",
    ]) {
      expect(log, secret).not.toContain(secret);
    }
  });

  it("logs a failed step by its name only, tries the others, and then fails the run", async () => {
    const message = "SECRET-DETAIL 借主テスト U-test-9";
    const broken = new Proxy(env.DB, {
      get: () => () => {
        throw new Error(message);
      },
    });
    const line = fakeLine();
    await expect(run(FIRST, AT_9_00, line, { ...settings, DB: broken })).rejects.toThrow(
      "steps failed: close, plan, send",
    );
    const log = logged.join("\n");
    expect(log).toContain("[cron] close failed (Error)");
    expect(log).toContain("[cron] plan failed (Error)");
    expect(log).toContain("[cron] send failed (Error)");
    expect(log).not.toContain("SECRET-DETAIL");
    expect(log).not.toContain("借主テスト");
    expect(line.fetchFn).not.toHaveBeenCalled();
  });
});
