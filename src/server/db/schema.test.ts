import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  createContact,
  createDelivery,
  createItem,
  createLoan,
  createUser,
  expectDbError,
  testDb,
} from "../test/factories";
import {
  contacts,
  invites,
  loans,
  notificationDeliveries,
  notificationItems,
  notificationRuns,
  sessions,
  users,
} from "./schema";

const CHECK = /CHECK constraint failed/;
const UNIQUE = /UNIQUE constraint failed/;
const FOREIGN_KEY = /FOREIGN KEY constraint failed/;
const PLAN_FIXED = /notification plan already fixed/;
const DELIVERY_CLOSED = /notification delivery is closed/;
const ITEM_IMMUTABLE = /notification item identity is immutable/;
const REWIND = /notification delivery cannot be rewound/;

describe("migrations", () => {
  it("create every table from DESIGN.md", async () => {
    const { results } = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY name",
    ).all<{ name: string }>();
    expect(results.map((r) => r.name)).toEqual([
      "contacts",
      "invites",
      "loans",
      "notification_deliveries",
      "notification_items",
      "notification_runs",
      "sessions",
      "users",
    ]);
  });

  it("create the notification guard triggers", async () => {
    const { results } = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name",
    ).all<{ name: string }>();
    expect(results.map((r) => r.name)).toEqual([
      "deliveries_reject_after_plan",
      "deliveries_reject_move_into_plan",
      "deliveries_reject_rewind",
      "items_reject_closed_delivery",
      "items_reject_identity_change",
    ]);
  });
});

describe("users", () => {
  it("rejects a duplicate LINE user ID", async () => {
    await createUser({ lineUserId: "U-dup" });
    await expectDbError(createUser({ lineUserId: "U-dup" }), UNIQUE);
  });

  it("fills timestamps and defaults", async () => {
    const user = await createUser();
    expect(user.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(user.isFriend).toBe(false);
    expect(user.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it("bumps updated_at on update", async () => {
    const user = await createUser();
    const [updated] = await testDb()
      .update(users)
      .set({ displayName: "変更後" })
      .where(eq(users.id, user.id))
      .returning();
    expect(updated?.updatedAt).not.toBe(user.updatedAt);
  });
});

describe("loans: amount (integer yen, 1..10,000,000)", () => {
  it.each([1, 3000, 10_000_000])("accepts %d", async (amountYen) => {
    const user = await createUser();
    const contact = await createContact(user.id);
    await expect(createLoan(user.id, contact.id, { amountYen })).resolves.toBeDefined();
  });

  it.each([0, -1, 10_000_001, 1.5])("rejects %d", async (amountYen) => {
    const user = await createUser();
    const contact = await createContact(user.id);
    await expectDbError(createLoan(user.id, contact.id, { amountYen }), CHECK);
  });

  it("rejects a money loan without an amount", async () => {
    const user = await createUser();
    const contact = await createContact(user.id);
    await expectDbError(createLoan(user.id, contact.id, { amountYen: null }), CHECK);
  });

  it("rejects an item name on a money loan", async () => {
    const user = await createUser();
    const contact = await createContact(user.id);
    await expectDbError(createLoan(user.id, contact.id, { itemName: "本" }), CHECK);
  });
});

describe("loans: dates and direction", () => {
  it("allows no due date", async () => {
    const user = await createUser();
    const contact = await createContact(user.id);
    await expect(createLoan(user.id, contact.id, { dueOn: null })).resolves.toBeDefined();
  });

  it("allows the due date to equal the lent date", async () => {
    const user = await createUser();
    const contact = await createContact(user.id);
    const loan = createLoan(user.id, contact.id, { lentOn: "2026-11-10", dueOn: "2026-11-10" });
    await expect(loan).resolves.toBeDefined();
  });

  it("rejects a due date before the lent date", async () => {
    const user = await createUser();
    const contact = await createContact(user.id);
    await expectDbError(
      createLoan(user.id, contact.id, { lentOn: "2026-11-10", dueOn: "2026-11-09" }),
      CHECK,
    );
  });

  it.each(["2026/11/10", "2026-11-1", "2026-11-10T00:00:00Z", ""])(
    "rejects a malformed date %j",
    async (lentOn) => {
      const user = await createUser();
      const contact = await createContact(user.id);
      await expectDbError(createLoan(user.id, contact.id, { lentOn, dueOn: null }), CHECK);
    },
  );

  it("rejects an unknown direction", async () => {
    const user = await createUser();
    const contact = await createContact(user.id);
    // Bypass the TypeScript enum to prove the DB itself enforces it.
    const direction = "gave" as "lent";
    await expectDbError(createLoan(user.id, contact.id, { direction }), CHECK);
  });
});

describe("loans: ownership integrity", () => {
  it("rejects a loan that points at another user's contact", async () => {
    const alice = await createUser();
    const bob = await createUser();
    const bobsContact = await createContact(bob.id);
    await expectDbError(createLoan(alice.id, bobsContact.id), FOREIGN_KEY);
  });

  it("rejects a loan for a contact that does not exist", async () => {
    const user = await createUser();
    await expectDbError(createLoan(user.id, crypto.randomUUID()), FOREIGN_KEY);
  });
});

describe("contacts", () => {
  it("rejects a blank name", async () => {
    const user = await createUser();
    await expectDbError(createContact(user.id, { name: "   " }), CHECK);
  });

  it("rejects linking a contact to its own owner", async () => {
    const user = await createUser();
    await expectDbError(createContact(user.id, { linkedUserId: user.id }), CHECK);
  });

  it("rejects linking the same counterpart twice for one owner", async () => {
    const owner = await createUser();
    const friend = await createUser();
    await createContact(owner.id, { linkedUserId: friend.id });
    await expectDbError(createContact(owner.id, { linkedUserId: friend.id }), UNIQUE);
  });

  it("allows many unlinked contacts", async () => {
    const owner = await createUser();
    await createContact(owner.id);
    await expect(createContact(owner.id)).resolves.toBeDefined();
  });

  it("cannot be deleted while it still has loans", async () => {
    const owner = await createUser();
    const contact = await createContact(owner.id);
    await createLoan(owner.id, contact.id);
    await expectDbError(testDb().delete(contacts).where(eq(contacts.id, contact.id)), FOREIGN_KEY);
  });
});

// Each test uses its own JST date: storage is shared within this file, and a notification_runs
// row closes its date for every later test.
describe("notifications: one delivery per recipient per day", () => {
  it("rejects a second delivery for the same recipient and JST date", async () => {
    const user = await createUser();
    await createDelivery(user.id, "2026-11-11");
    await expectDbError(createDelivery(user.id, "2026-11-11"), UNIQUE);
  });
});

describe("notifications: due date changes (loan_id, due_on, day_offset)", () => {
  it("allows a new item for the new due date and keeps the old history", async () => {
    const db = testDb();
    const user = await createUser();
    const contact = await createContact(user.id);
    const loan = await createLoan(user.id, contact.id, { dueOn: "2026-11-10" });
    // d = 1 for the old due date was sent on 11-11.
    const first = await createDelivery(user.id, "2026-11-11");
    const oldItem = await createItem(first.id, loan.id, { dueOn: "2026-11-10", dayOffset: 1 });
    await db
      .update(notificationDeliveries)
      .set({ status: "sent", attempts: 1 })
      .where(eq(notificationDeliveries.id, first.id));
    await db
      .update(notificationItems)
      .set({ status: "sent" })
      .where(eq(notificationItems.id, oldItem.id));

    // The due date moves to 11-20; d = 1 is now 11-21 and must not be swallowed by the old row.
    await db.update(loans).set({ dueOn: "2026-11-20" }).where(eq(loans.id, loan.id));
    const second = await createDelivery(user.id, "2026-11-21");
    await expect(
      createItem(second.id, loan.id, { dueOn: "2026-11-20", dayOffset: 1 }),
    ).resolves.toBeDefined();

    const history = await db
      .select({ dueOn: notificationItems.dueOn, status: notificationItems.status })
      .from(notificationItems)
      .where(eq(notificationItems.loanId, loan.id))
      .orderBy(notificationItems.dueOn);
    expect(history).toEqual([
      { dueOn: "2026-11-10", status: "sent" },
      { dueOn: "2026-11-20", status: "planned" },
    ]);
  });

  it("rejects the same stage of the same due date twice", async () => {
    const user = await createUser();
    const contact = await createContact(user.id);
    const loan = await createLoan(user.id, contact.id);
    const first = await createDelivery(user.id, "2026-11-11");
    await createItem(first.id, loan.id, { dueOn: "2026-11-10", dayOffset: 1 });
    const second = await createDelivery(user.id, "2026-11-12");
    await expectDbError(
      createItem(second.id, loan.id, { dueOn: "2026-11-10", dayOffset: 1 }),
      UNIQUE,
    );
  });

  it("rejects a malformed snapshot due date", async () => {
    const user = await createUser();
    const contact = await createContact(user.id);
    const loan = await createLoan(user.id, contact.id);
    const delivery = await createDelivery(user.id, "2026-11-11");
    await expectDbError(createItem(delivery.id, loan.id, { dueOn: "2026/11/10" }), CHECK);
  });
});

describe("notifications: the daily plan is fixed once (notification_runs)", () => {
  it("rejects deliveries and items added after the plan for that date", async () => {
    const db = testDb();
    const lender = await createUser();
    const contact = await createContact(lender.id);
    const loan = await createLoan(lender.id, contact.id, { dueOn: "2027-01-09" });
    const delivery = await createDelivery(lender.id, "2027-01-10");
    await createItem(delivery.id, loan.id, { dueOn: "2027-01-09", dayOffset: 1 });
    await db.insert(notificationRuns).values({ jstDate: "2027-01-10" });

    // 9:10 — a new loan whose d = 1 is also today, for the same and for a new recipient.
    const late = await createLoan(lender.id, contact.id, { dueOn: "2027-01-09" });
    await expectDbError(
      createItem(delivery.id, late.id, { dueOn: "2027-01-09", dayOffset: 1 }),
      DELIVERY_CLOSED,
    );
    const other = await createUser();
    await expectDbError(createDelivery(other.id, "2027-01-10"), PLAN_FIXED);
    // The next day is still open.
    await expect(createDelivery(other.id, "2027-01-11")).resolves.toBeDefined();
  });

  it("rejects moving an open delivery into a fixed date, then adding items through it", async () => {
    const db = testDb();
    const user = await createUser();
    const contact = await createContact(user.id);
    const late = await createLoan(user.id, contact.id, { dueOn: "2027-04-09" });
    await db.insert(notificationRuns).values({ jstDate: "2027-04-10" });
    // The loophole: an open (unfixed) date's delivery re-dated into the fixed 04-10 plan.
    const open = await createDelivery(user.id, "2027-04-11");

    await expectDbError(
      db
        .update(notificationDeliveries)
        .set({ jstDate: "2027-04-10" })
        .where(eq(notificationDeliveries.id, open.id)),
      PLAN_FIXED,
    );
    const [after] = await db
      .select({ jstDate: notificationDeliveries.jstDate })
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.id, open.id));
    expect(after?.jstDate).toBe("2027-04-11");
    // It stays open on its own date; nothing joined the fixed plan.
    await expect(
      createItem(open.id, late.id, { dueOn: "2027-04-09", dayOffset: 2 }),
    ).resolves.toBeDefined();
    expect(
      await db.$count(notificationDeliveries, eq(notificationDeliveries.jstDate, "2027-04-10")),
    ).toBe(0);
  });

  it("rejects handing a fixed date's delivery to another recipient", async () => {
    const db = testDb();
    const user = await createUser();
    const other = await createUser();
    const delivery = await createDelivery(user.id, "2027-05-10");
    await db.insert(notificationRuns).values({ jstDate: "2027-05-10" });

    await expectDbError(
      db
        .update(notificationDeliveries)
        .set({ recipientUserId: other.id })
        .where(eq(notificationDeliveries.id, delivery.id)),
      PLAN_FIXED,
    );
  });

  it("still lets the sender update a fixed date's delivery and re-set the same date", async () => {
    const db = testDb();
    const user = await createUser();
    const delivery = await createDelivery(user.id, "2027-06-10");
    await db.insert(notificationRuns).values({ jstDate: "2027-06-10" });

    await db
      .update(notificationDeliveries)
      .set({ status: "sending", attempts: 1 })
      .where(eq(notificationDeliveries.id, delivery.id));
    await db
      .update(notificationDeliveries)
      .set({
        status: "sent",
        sentAt: "2027-06-10T00:00:01.000Z",
        jstDate: "2027-06-10",
        recipientUserId: user.id,
      })
      .where(eq(notificationDeliveries.id, delivery.id));
    const [after] = await db
      .select({ status: notificationDeliveries.status })
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.id, delivery.id));
    expect(after?.status).toBe("sent");
  });

  it("rolls back a second planning batch (9:30 / 10:30) without adding anything", async () => {
    const db = testDb();
    await db.insert(notificationRuns).values({ jstDate: "2027-02-10" });
    const user = await createUser();
    const contact = await createContact(user.id);
    const loan = await createLoan(user.id, contact.id, { dueOn: "2027-02-09" });
    const deliveryId = crypto.randomUUID();

    await expectDbError(
      db.batch([
        db
          .insert(notificationDeliveries)
          .values({ id: deliveryId, recipientUserId: user.id, jstDate: "2027-02-10" }),
        db.insert(notificationItems).values({
          deliveryId,
          loanId: loan.id,
          dueOn: "2027-02-09",
          dayOffset: 1,
          audience: "self",
        }),
        db.insert(notificationRuns).values({ jstDate: "2027-02-10" }),
      ]),
      PLAN_FIXED,
    );
    // A day with nothing to send still has its run row, so replanning fails too.
    await expectDbError(db.insert(notificationRuns).values({ jstDate: "2027-02-10" }), UNIQUE);
    expect(await db.$count(notificationDeliveries, eq(notificationDeliveries.id, deliveryId))).toBe(
      0,
    );
    expect(await db.$count(notificationItems, eq(notificationItems.loanId, loan.id))).toBe(0);
  });

  it("leaves no run row when the 9:00 planning batch fails, so a retry can plan", async () => {
    const db = testDb();
    const user = await createUser();
    const status = "queued" as "pending"; // forces the batch to fail midway
    await expectDbError(
      db.batch([
        db
          .insert(notificationDeliveries)
          .values({ recipientUserId: user.id, jstDate: "2027-03-10" }),
        db
          .insert(notificationDeliveries)
          .values({ recipientUserId: (await createUser()).id, jstDate: "2027-03-10", status }),
        db.insert(notificationRuns).values({ jstDate: "2027-03-10" }),
      ]),
      CHECK,
    );
    expect(await db.$count(notificationRuns, eq(notificationRuns.jstDate, "2027-03-10"))).toBe(0);
    expect(
      await db.$count(notificationDeliveries, eq(notificationDeliveries.jstDate, "2027-03-10")),
    ).toBe(0);

    // The 9:30 run plans the same day from scratch.
    await db.batch([
      db.insert(notificationDeliveries).values({ recipientUserId: user.id, jstDate: "2027-03-10" }),
      db.insert(notificationRuns).values({ jstDate: "2027-03-10" }),
    ]);
    expect(
      await db.$count(notificationDeliveries, eq(notificationDeliveries.jstDate, "2027-03-10")),
    ).toBe(1);
  });
});

describe("notifications: attempted deliveries are closed to new items", () => {
  it.each([
    { status: "sending", attempts: 0 },
    { status: "sent", attempts: 1 },
    { status: "retry", attempts: 1 },
    { status: "failed_permanent", attempts: 1 },
    { status: "skipped_quota", attempts: 0 },
    { status: "cancelled", attempts: 0 },
    { status: "pending", attempts: 1 },
  ] as const)("rejects an item for a $status delivery (attempts $attempts)", async (state) => {
    const user = await createUser();
    const contact = await createContact(user.id);
    const loan = await createLoan(user.id, contact.id);
    const delivery = await createDelivery(user.id, "2026-11-11", state);
    await expectDbError(createItem(delivery.id, loan.id), DELIVERY_CLOSED);
  });

  it("allows items for a pending, never-attempted delivery", async () => {
    const user = await createUser();
    const contact = await createContact(user.id);
    const loan = await createLoan(user.id, contact.id);
    const delivery = await createDelivery(user.id, "2026-11-11");
    await expect(createItem(delivery.id, loan.id)).resolves.toBeDefined();
  });
});

describe("notifications: deliveries never go back", () => {
  async function attempted() {
    const db = testDb();
    const user = await createUser();
    const contact = await createContact(user.id);
    const loan = await createLoan(user.id, contact.id);
    const delivery = await createDelivery(user.id, "2026-11-11");
    await db
      .update(notificationDeliveries)
      .set({ status: "sending", attempts: 1 })
      .where(eq(notificationDeliveries.id, delivery.id));
    const setState = (state: Partial<typeof notificationDeliveries.$inferInsert>) =>
      db
        .update(notificationDeliveries)
        .set(state)
        .where(eq(notificationDeliveries.id, delivery.id));
    return { db, loan, delivery, setState };
  }

  it("rejects rewinding sending / 1 to pending / 0", async () => {
    const { setState } = await attempted();
    await expectDbError(setState({ status: "pending", attempts: 0 }), REWIND);
  });

  it("rejects rewinding sending / 1 to pending / 1", async () => {
    const { setState } = await attempted();
    await expectDbError(setState({ status: "pending" }), REWIND);
  });

  it("rejects lowering attempts without touching the status", async () => {
    const { setState } = await attempted();
    await setState({ status: "retry" });
    await expectDbError(setState({ attempts: 0 }), REWIND);
  });

  it("keeps an attempted delivery closed to items after a rejected rewind", async () => {
    const { db, loan, delivery, setState } = await attempted();
    await expectDbError(setState({ status: "pending", attempts: 0 }), REWIND);
    const [after] = await db
      .select({ status: notificationDeliveries.status, attempts: notificationDeliveries.attempts })
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.id, delivery.id));
    expect(after).toEqual({ status: "sending", attempts: 1 });
    await expectDbError(createItem(delivery.id, loan.id), DELIVERY_CLOSED);
  });

  it.each([
    {
      name: "pending → sending → retry → sending → retry → sending → sent (3 attempts)",
      steps: [
        { status: "sending", attempts: 1 },
        { status: "retry", attempts: 1 },
        { status: "sending", attempts: 2 },
        { status: "retry", attempts: 2 },
        { status: "sending", attempts: 3 },
        { status: "sent", attempts: 3 },
      ],
    },
    {
      name: "pending → sending → failed_permanent",
      steps: [
        { status: "sending", attempts: 1 },
        { status: "failed_permanent", attempts: 1 },
      ],
    },
    {
      name: "pending → sending → cancelled",
      steps: [
        { status: "sending", attempts: 1 },
        { status: "cancelled", attempts: 1 },
      ],
    },
    { name: "pending → skipped_quota", steps: [{ status: "skipped_quota", attempts: 0 }] },
    { name: "pending → cancelled", steps: [{ status: "cancelled", attempts: 0 }] },
    { name: "pending → pending (same values)", steps: [{ status: "pending", attempts: 0 }] },
  ] as const)("allows the normal transition $name", async ({ steps }) => {
    const db = testDb();
    const user = await createUser();
    const delivery = await createDelivery(user.id, "2026-11-11");
    for (const step of steps) {
      await db
        .update(notificationDeliveries)
        .set(step)
        .where(eq(notificationDeliveries.id, delivery.id));
    }
    const [after] = await db
      .select({ status: notificationDeliveries.status, attempts: notificationDeliveries.attempts })
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.id, delivery.id));
    expect(after).toEqual(steps.at(-1));
  });
});

describe("notifications: item identity is immutable", () => {
  async function plannedItem() {
    const db = testDb();
    const user = await createUser();
    const contact = await createContact(user.id);
    const loan = await createLoan(user.id, contact.id);
    const otherLoan = await createLoan(user.id, contact.id);
    const delivery = await createDelivery(user.id, "2026-11-11");
    const otherDelivery = await createDelivery(user.id, "2026-11-12");
    const item = await createItem(delivery.id, loan.id);
    const update = (values: Partial<typeof notificationItems.$inferInsert>) =>
      db.update(notificationItems).set(values).where(eq(notificationItems.id, item.id));
    return { db, item, update, otherLoanId: otherLoan.id, otherDeliveryId: otherDelivery.id };
  }

  it.each(["deliveryId", "loanId", "dueOn", "dayOffset", "audience"] as const)(
    "rejects actually changing %s",
    async (column) => {
      const { update, otherLoanId, otherDeliveryId } = await plannedItem();
      const changed = {
        deliveryId: otherDeliveryId,
        loanId: otherLoanId,
        dueOn: "2026-11-20",
        dayOffset: 3,
        audience: "forward",
      } as const;
      await expectDbError(update({ [column]: changed[column] }), ITEM_IMMUTABLE);
    },
  );

  it("allows re-setting every identity column to its current value", async () => {
    const { db, item, update } = await plannedItem();
    await update({
      deliveryId: item.deliveryId,
      loanId: item.loanId,
      dueOn: item.dueOn,
      dayOffset: item.dayOffset,
      audience: item.audience,
      status: "sent",
    });
    const [after] = await db
      .select()
      .from(notificationItems)
      .where(eq(notificationItems.id, item.id));
    expect(after).toEqual({ ...item, status: "sent" });
  });

  it("allows changing only the status", async () => {
    const { db, item, update } = await plannedItem();
    await update({ status: "cancelled" });
    const [after] = await db
      .select({ status: notificationItems.status })
      .from(notificationItems)
      .where(eq(notificationItems.id, item.id));
    expect(after?.status).toBe("cancelled");
  });
});

describe("notifications: statuses", () => {
  it.each([
    "pending",
    "sending",
    "sent",
    "retry",
    "failed_permanent",
    "skipped_quota",
    "cancelled",
  ] as const)("accepts delivery status %s", async (status) => {
    const user = await createUser();
    await expect(createDelivery(user.id, "2026-11-11", { status })).resolves.toBeDefined();
  });

  it.each(["failed", "queued"])("rejects delivery status %s", async (value) => {
    const user = await createUser();
    const status = value as "pending";
    await expectDbError(createDelivery(user.id, "2026-11-11", { status }), CHECK);
  });

  it("rejects an unknown item status", async () => {
    const user = await createUser();
    const contact = await createContact(user.id);
    const loan = await createLoan(user.id, contact.id);
    const delivery = await createDelivery(user.id, "2026-11-11");
    const status = "done" as "planned";
    await expectDbError(createItem(delivery.id, loan.id, { status }), CHECK);
  });
});

describe("deletion by users (physical, cascading on purpose)", () => {
  it("deleting a user removes all of their data", async () => {
    const db = testDb();
    const user = await createUser();
    const contact = await createContact(user.id);
    const loan = await createLoan(user.id, contact.id);
    await db
      .insert(sessions)
      .values({ id: "hash-1", userId: user.id, expiresAt: "2099-01-01T00:00:00.000Z" });
    await db
      .insert(invites)
      .values({ contactId: contact.id, tokenHash: "t-1", expiresAt: "2099-01-01T00:00:00.000Z" });
    const delivery = await createDelivery(user.id, "2026-11-11");
    await createItem(delivery.id, loan.id);

    await db.delete(users).where(eq(users.id, user.id));

    // Storage is isolated per test file (not per test), so count only this user's rows.
    expect(await db.$count(users, eq(users.id, user.id))).toBe(0);
    expect(await db.$count(sessions, eq(sessions.userId, user.id))).toBe(0);
    expect(await db.$count(contacts, eq(contacts.ownerUserId, user.id))).toBe(0);
    expect(await db.$count(invites, eq(invites.contactId, contact.id))).toBe(0);
    expect(await db.$count(loans, eq(loans.ownerUserId, user.id))).toBe(0);
    expect(
      await db.$count(notificationDeliveries, eq(notificationDeliveries.id, delivery.id)),
    ).toBe(0);
    expect(await db.$count(notificationItems, eq(notificationItems.loanId, loan.id))).toBe(0);
  });

  it("deleting a counterpart keeps the lender's records but unlinks them", async () => {
    const db = testDb();
    const lender = await createUser();
    const borrower = await createUser();
    const contact = await createContact(lender.id, {
      linkedUserId: borrower.id,
      linkedAt: "2026-11-01T00:00:00.000Z",
    });
    await createLoan(lender.id, contact.id);

    await db.delete(users).where(eq(users.id, borrower.id));

    const [after] = await db.select().from(contacts).where(eq(contacts.id, contact.id));
    expect(after?.linkedUserId).toBeNull();
    expect(await db.$count(loans, eq(loans.ownerUserId, lender.id))).toBe(1);
  });

  it("deleting a loan removes its notification history, even sent items", async () => {
    const db = testDb();
    const user = await createUser();
    const contact = await createContact(user.id);
    const loan = await createLoan(user.id, contact.id);
    const delivery = await createDelivery(user.id, "2026-11-11");
    const item = await createItem(delivery.id, loan.id);
    await db
      .update(notificationDeliveries)
      .set({ status: "sent", attempts: 1 })
      .where(eq(notificationDeliveries.id, delivery.id));
    await db
      .update(notificationItems)
      .set({ status: "sent" })
      .where(eq(notificationItems.id, item.id));

    await db.delete(loans).where(eq(loans.id, loan.id));

    expect(await db.$count(notificationItems, eq(notificationItems.loanId, loan.id))).toBe(0);
    expect(
      await db.$count(notificationDeliveries, eq(notificationDeliveries.id, delivery.id)),
    ).toBe(1);
  });
});
