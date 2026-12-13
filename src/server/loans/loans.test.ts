import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../app";
import { createSession } from "../auth/session";
import { loans, notificationItems, users } from "../db/schema";
import {
  createContact,
  createDelivery,
  createItem,
  createLoan,
  createUser,
  testDb,
} from "../test/factories";

// 2026-12-12 09:00 JST.
const NOW = new Date("2026-12-12T00:00:00Z");
let clock = NOW;
const app = createApp({ now: () => clock });

const COOKIE = "__Host-session";

type Person = { id: string; cookie: string };

// A user who is already logged in. The session is created directly (LINE is not involved).
async function person(name: string): Promise<Person> {
  const user = await createUser({ displayName: name });
  const token = await createSession(testDb(), user.id, NOW);
  return { id: user.id, cookie: `${COOKIE}=${token}` };
}

const request = (method: string, path: string, who?: Person, body?: unknown) =>
  app.request(
    path,
    {
      method,
      headers: {
        ...(who ? { Cookie: who.cookie } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined
        ? {}
        : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    },
    env,
  );

type LoanJson = {
  id: string;
  contactId: string;
  contactName: string;
  direction: string;
  amountYen: number;
  lentOn: string;
  dueOn: string | null;
  memo: string | null;
  returnedAt: string | null;
  isOverdue: boolean;
  lastNotifiedOn: string | null;
  createdAt: string;
};

const listLoans = async (who: Person, query = "") =>
  ((await (await request("GET", `/api/loans${query}`, who)).json()) as { loans: LoanJson[] }).loans;

const validBody = (contactId: string, overrides: Record<string, unknown> = {}) => ({
  contactId,
  direction: "lent",
  amountYen: 3000,
  lentOn: "2026-12-01",
  dueOn: "2026-12-20",
  memo: "ランチ代",
  ...overrides,
});

const dbLoan = async (id: string) =>
  (await testDb().select().from(loans).where(eq(loans.id, id)))[0];

let logged: string[];
beforeEach(async () => {
  // Storage is isolated per test file, not per test: start every test from empty tables.
  await testDb().delete(users);
  clock = NOW;
  logged = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
});

describe("every loans endpoint needs a login", () => {
  const calls: [string, string, unknown][] = [
    ["GET", "/api/loans", undefined],
    ["POST", "/api/loans", validBody("x")],
    ["GET", "/api/loans/some-id", undefined],
    ["PATCH", "/api/loans/some-id", { memo: "x" }],
    ["DELETE", "/api/loans/some-id", undefined],
    ["POST", "/api/loans/some-id/return", undefined],
    ["DELETE", "/api/loans/some-id/return", undefined],
  ];
  for (const [method, path, body] of calls) {
    it(`${method} ${path} is 401 without a session`, async () => {
      const res = await request(method, path, undefined, body);
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ error: { code: "unauthorized" } });
    });
  }
});

describe("POST /api/loans", () => {
  it("creates a loan owned by the logged-in user and returns 201", async () => {
    const me = await person("自分");
    const contact = await createContact(me.id, { name: "ケンタ" });
    const res = await request("POST", "/api/loans", me, validBody(contact.id));
    expect(res.status).toBe(201);
    const body = (await res.json()) as LoanJson;
    expect(body).toMatchObject({
      contactId: contact.id,
      contactName: "ケンタ",
      direction: "lent",
      amountYen: 3000,
      lentOn: "2026-12-01",
      dueOn: "2026-12-20",
      memo: "ランチ代",
      returnedAt: null,
      isOverdue: false,
      lastNotifiedOn: null,
    });
    const row = await dbLoan(body.id);
    expect(row).toMatchObject({ ownerUserId: me.id, kind: "money", itemName: null });
  });

  it("accepts a loan without a due date or memo", async () => {
    const me = await person("自分");
    const contact = await createContact(me.id);
    const res = await request("POST", "/api/loans", me, {
      contactId: contact.id,
      direction: "borrowed",
      amountYen: 500,
      lentOn: "2026-12-01",
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ direction: "borrowed", dueOn: null, memo: null });
  });

  it("stores a blank memo as null and trims the rest", async () => {
    const me = await person("自分");
    const contact = await createContact(me.id);
    const blank = await request("POST", "/api/loans", me, validBody(contact.id, { memo: "   " }));
    expect(((await blank.json()) as LoanJson).memo).toBeNull();
    const trimmed = await request(
      "POST",
      "/api/loans",
      me,
      validBody(contact.id, { memo: " 飲み会 " }),
    );
    expect(((await trimmed.json()) as LoanJson).memo).toBe("飲み会");
  });

  describe("amount boundary (1 to 10,000,000 yen, whole numbers)", () => {
    it.each([1, 10_000_000, 5000])("accepts %s", async (amountYen) => {
      const me = await person("自分");
      const contact = await createContact(me.id);
      const res = await request("POST", "/api/loans", me, validBody(contact.id, { amountYen }));
      expect(res.status).toBe(201);
    });

    it.each<[unknown, string]>([
      [0, "zero"],
      [-1, "negative"],
      [10_000_001, "one over the limit"],
      [1.5, "a fraction"],
      ["3000", "a string"],
      [null, "null"],
      [true, "a boolean"],
      [1e21, "huge"],
    ])("rejects %j (%s) with an amountYen field error", async (amountYen, _why) => {
      const me = await person("自分");
      const contact = await createContact(me.id);
      const res = await request("POST", "/api/loans", me, validBody(contact.id, { amountYen }));
      expect(res.status).toBe(400);
      const body = (await res.json()) as {
        error: { code: string; fields: Record<string, string> };
      };
      expect(body.error.code).toBe("invalid_request");
      expect(body.error.fields.amountYen).toMatch(/1円〜10,000,000円/);
      expect(await listLoans(me)).toEqual([]);
    });
  });

  describe("dates", () => {
    it.each([
      "2026-02-30",
      "2026-12-7",
      "2026/12/07",
      "2026-12-07T00:00:00Z",
      "",
      "tomorrow",
      20261207,
    ])("rejects the lent date %j", async (lentOn) => {
      const me = await person("自分");
      const contact = await createContact(me.id);
      const res = await request(
        "POST",
        "/api/loans",
        me,
        validBody(contact.id, { lentOn, dueOn: null }),
      );
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { fields: object } }).error.fields).toHaveProperty(
        "lentOn",
      );
    });

    it.each(["2026-02-29", "2026-13-01", "12/20", "", 1])(
      "rejects the due date %j",
      async (dueOn) => {
        const me = await person("自分");
        const contact = await createContact(me.id);
        const res = await request("POST", "/api/loans", me, validBody(contact.id, { dueOn }));
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: { fields: object } }).error.fields).toHaveProperty(
          "dueOn",
        );
      },
    );

    it("accepts the due date on the same day as the lent date, rejects one day before", async () => {
      const me = await person("自分");
      const contact = await createContact(me.id);
      const same = await request(
        "POST",
        "/api/loans",
        me,
        validBody(contact.id, { dueOn: "2026-12-01" }),
      );
      expect(same.status).toBe(201);
      const before = await request(
        "POST",
        "/api/loans",
        me,
        validBody(contact.id, { dueOn: "2026-11-30" }),
      );
      expect(before.status).toBe(400);
      expect(await before.json()).toMatchObject({
        error: { fields: { dueOn: "返却期限は貸した日・借りた日以降にしてください。" } },
      });
    });

    it("on an edit that moves only the lent date past the due date, blames the lent date", async () => {
      const me = await person("自分");
      const contact = await createContact(me.id);
      const created = await request(
        "POST",
        "/api/loans",
        me,
        validBody(contact.id, { lentOn: "2026-12-01", dueOn: "2026-12-10" }),
      );
      const { id } = (await created.json()) as { id: string };
      const res = await request("PATCH", `/api/loans/${id}`, me, { lentOn: "2026-12-11" });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({
        error: { fields: { lentOn: "貸した日・借りた日は返却期限以前にしてください。" } },
      });
    });

    it("accepts a leap day", async () => {
      const me = await person("自分");
      const contact = await createContact(me.id);
      const res = await request(
        "POST",
        "/api/loans",
        me,
        validBody(contact.id, { lentOn: "2028-02-29", dueOn: "2028-03-01" }),
      );
      expect(res.status).toBe(201);
    });
  });

  it("limits direction and memo, and reports every bad field at once", async () => {
    const me = await person("自分");
    const contact = await createContact(me.id);
    const ok500 = await request(
      "POST",
      "/api/loans",
      me,
      validBody(contact.id, { memo: "あ".repeat(500) }),
    );
    expect(ok500.status).toBe(201);

    const res = await request("POST", "/api/loans", me, {
      contactId: contact.id,
      direction: "gave",
      amountYen: 0,
      lentOn: "bad",
      memo: "あ".repeat(501),
    });
    expect(res.status).toBe(400);
    const fields = ((await res.json()) as { error: { fields: Record<string, string> } }).error
      .fields;
    expect(Object.keys(fields).sort()).toEqual(["amountYen", "direction", "lentOn", "memo"]);
  });

  it("rejects a missing, empty or unreadable body", async () => {
    const me = await person("自分");
    for (const body of [{}, "not json", "null", "[]"]) {
      expect((await request("POST", "/api/loans", me, body)).status).toBe(400);
    }
  });

  it("is 404 for a contact that is not mine, and the same as for one that does not exist", async () => {
    const me = await person("自分");
    const other = await person("他人");
    const theirs = await createContact(other.id);
    const a = await request("POST", "/api/loans", me, validBody(theirs.id));
    const b = await request(
      "POST",
      "/api/loans",
      me,
      validBody("00000000-0000-0000-0000-000000000000"),
    );
    expect(a.status).toBe(404);
    expect(b.status).toBe(404);
    expect(await a.json()).toEqual(await b.json());
    expect(await listLoans(me)).toEqual([]);
    expect(await listLoans(other)).toEqual([]);
  });

  it("ignores owner, returned time and kind in the body", async () => {
    const me = await person("自分");
    const other = await person("他人");
    const contact = await createContact(me.id);
    const res = await request(
      "POST",
      "/api/loans",
      me,
      validBody(contact.id, {
        ownerUserId: other.id,
        returnedAt: NOW.toISOString(),
        kind: "item",
        itemName: "ゲーム機",
      }),
    );
    expect(res.status).toBe(201);
    const row = await dbLoan(((await res.json()) as LoanJson).id);
    expect(row).toMatchObject({
      ownerUserId: me.id,
      returnedAt: null,
      kind: "money",
      itemName: null,
    });
  });
});

describe("GET /api/loans", () => {
  it("returns only my own loans", async () => {
    const me = await person("自分");
    const other = await person("他人");
    const mine = await createContact(me.id, { name: "私の相手" });
    const theirs = await createContact(other.id, { name: "他人の相手" });
    await createLoan(me.id, mine.id, { amountYen: 111 });
    await createLoan(other.id, theirs.id, { amountYen: 222 });
    expect((await listLoans(me)).map((l) => l.amountYen)).toEqual([111]);
    expect((await listLoans(other)).map((l) => l.amountYen)).toEqual([222]);
  });

  it("shows the contact's name and no internal or other people's data", async () => {
    const me = await person("自分");
    const partner = await createUser({ displayName: "連携相手の本名" });
    const contact = await createContact(me.id, { name: "呼び名", linkedUserId: partner.id });
    await createLoan(me.id, contact.id);
    const text = await (await request("GET", "/api/loans", me)).text();
    expect(text).toContain("呼び名");
    expect(text).not.toMatch(/連携相手の本名|ownerUserId|linkedUserId|lineUserId|itemName|kind/);
    expect(text).not.toContain(partner.id);
  });

  it("filters by status", async () => {
    const me = await person("自分");
    const contact = await createContact(me.id);
    await createLoan(me.id, contact.id, { amountYen: 1 });
    await createLoan(me.id, contact.id, { amountYen: 2, returnedAt: NOW.toISOString() });
    expect((await listLoans(me, "?status=open")).map((l) => l.amountYen)).toEqual([1]);
    expect((await listLoans(me, "?status=returned")).map((l) => l.amountYen)).toEqual([2]);
    expect(await listLoans(me)).toHaveLength(2);
  });

  it("rejects an unknown status with a status field error", async () => {
    const me = await person("自分");
    const res = await request("GET", "/api/loans?status=all", me);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { fields: { status: expect.any(String) } } });
  });

  it("filters by contact, and answers 404 for a contact that is not mine", async () => {
    const me = await person("自分");
    const other = await person("他人");
    const a = await createContact(me.id, { name: "A" });
    const b = await createContact(me.id, { name: "B" });
    const theirs = await createContact(other.id);
    await createLoan(me.id, a.id, { amountYen: 1 });
    await createLoan(me.id, b.id, { amountYen: 2 });
    await createLoan(other.id, theirs.id, { amountYen: 3 });

    expect((await listLoans(me, `?contactId=${a.id}`)).map((l) => l.amountYen)).toEqual([1]);
    expect(await listLoans(me, `?contactId=${a.id}&status=returned`)).toEqual([]);
    const notMine = await request("GET", `/api/loans?contactId=${theirs.id}`, me);
    const unknown = await request("GET", "/api/loans?contactId=unknown", me);
    expect(notMine.status).toBe(404);
    expect(await notMine.json()).toEqual(await unknown.json());
  });

  it("lists open loans by due date (no due date last), returned ones newest first", async () => {
    const me = await person("自分");
    const contact = await createContact(me.id);
    await createLoan(me.id, contact.id, { amountYen: 1, dueOn: null });
    await createLoan(me.id, contact.id, { amountYen: 2, dueOn: "2026-12-20" });
    await createLoan(me.id, contact.id, {
      amountYen: 3,
      dueOn: "2026-12-05",
      lentOn: "2026-11-15",
    });
    await createLoan(me.id, contact.id, {
      amountYen: 4,
      dueOn: "2026-12-05",
      lentOn: "2026-11-01",
    });
    expect((await listLoans(me, "?status=open")).map((l) => l.amountYen)).toEqual([4, 3, 2, 1]);

    await createLoan(me.id, contact.id, { amountYen: 5, returnedAt: "2026-12-01T00:00:00.000Z" });
    await createLoan(me.id, contact.id, { amountYen: 6, returnedAt: "2026-12-10T00:00:00.000Z" });
    expect((await listLoans(me, "?status=returned")).map((l) => l.amountYen)).toEqual([6, 5]);
  });

  describe("isOverdue follows today in JST", () => {
    it("is false on the due date and true from the next JST day (boundary at 15:00 UTC)", async () => {
      const me = await person("自分");
      const contact = await createContact(me.id);
      await createLoan(me.id, contact.id, { dueOn: "2026-12-11" });

      clock = new Date("2026-12-11T14:59:59Z"); // 23:59:59 JST on the 11th: due today
      expect((await listLoans(me))[0]?.isOverdue).toBe(false);
      clock = new Date("2026-12-11T15:00:00Z"); // 00:00:00 JST on the 12th: overdue
      expect((await listLoans(me))[0]?.isOverdue).toBe(true);
    });

    it("is false for a loan without a due date or one that was returned", async () => {
      const me = await person("自分");
      const contact = await createContact(me.id);
      await createLoan(me.id, contact.id, { amountYen: 1, dueOn: null });
      await createLoan(me.id, contact.id, {
        amountYen: 2,
        lentOn: "2025-12-01",
        dueOn: "2026-01-01",
        returnedAt: "2026-12-01T00:00:00.000Z",
      });
      expect((await listLoans(me)).map((l) => l.isOverdue)).toEqual([false, false]);
    });
  });

  describe("lastNotifiedOn", () => {
    const addItem = async (
      recipientId: string,
      loanId: string,
      jstDate: string,
      status: "planned" | "sent" | "cancelled",
      audience: "borrower" | "forward" | "self",
      dayOffset: number,
    ) => {
      const delivery = await createDelivery(recipientId, jstDate);
      const item = await createItem(delivery.id, loanId, { audience, dayOffset });
      // Items are created planned; only the status may change afterwards (trigger).
      if (status !== "planned") {
        await testDb()
          .update(notificationItems)
          .set({ status })
          .where(eq(notificationItems.id, item.id));
      }
    };

    it("is the latest date a message really reached the other person", async () => {
      const me = await person("自分");
      const borrower = await person("借りた人");
      const contact = await createContact(me.id, { linkedUserId: borrower.id });
      const loan = await createLoan(me.id, contact.id);
      await addItem(borrower.id, loan.id, "2026-12-08", "sent", "borrower", 1);
      await addItem(borrower.id, loan.id, "2026-12-10", "sent", "borrower", 3);
      expect((await listLoans(me))[0]?.lastNotifiedOn).toBe("2026-12-10");
    });

    it("ignores planned and cancelled items", async () => {
      const me = await person("自分");
      const borrower = await person("借りた人");
      const contact = await createContact(me.id, { linkedUserId: borrower.id });
      const loan = await createLoan(me.id, contact.id);
      await addItem(borrower.id, loan.id, "2026-12-08", "planned", "borrower", 1);
      await addItem(borrower.id, loan.id, "2026-12-10", "cancelled", "borrower", 3);
      expect((await listLoans(me))[0]?.lastNotifiedOn).toBeNull();
    });

    it("ignores messages that went to me (forward and self), not to the other person", async () => {
      const me = await person("自分");
      const contact = await createContact(me.id);
      const loan = await createLoan(me.id, contact.id);
      await addItem(me.id, loan.id, "2026-12-08", "sent", "forward", 1);
      const borrowed = await createLoan(me.id, contact.id, {
        direction: "borrowed",
        dueOn: "2026-12-09",
      });
      await addItem(me.id, borrowed.id, "2026-12-09", "sent", "self", -1);
      expect((await listLoans(me)).map((l) => l.lastNotifiedOn)).toEqual([null, null]);
    });

    it("is per loan", async () => {
      const me = await person("自分");
      const borrower = await person("借りた人");
      const contact = await createContact(me.id, { linkedUserId: borrower.id });
      const a = await createLoan(me.id, contact.id, { amountYen: 1, dueOn: "2026-12-01" });
      await createLoan(me.id, contact.id, { amountYen: 2, dueOn: "2026-12-02" });
      await addItem(borrower.id, a.id, "2026-12-09", "sent", "borrower", 1);
      expect((await listLoans(me)).map((l) => [l.amountYen, l.lastNotifiedOn])).toEqual([
        [1, "2026-12-09"],
        [2, null],
      ]);
    });
  });
});

describe("GET /api/loans/:id", () => {
  it("returns my loan", async () => {
    const me = await person("自分");
    const contact = await createContact(me.id);
    const loan = await createLoan(me.id, contact.id, { memo: "メモ" });
    const res = await request("GET", `/api/loans/${loan.id}`, me);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: loan.id, memo: "メモ" });
  });

  it("is 404 for another user's loan, exactly like one that does not exist", async () => {
    const me = await person("自分");
    const other = await person("他人");
    const loan = await createLoan(other.id, (await createContact(other.id)).id);
    const a = await request("GET", `/api/loans/${loan.id}`, me);
    const b = await request("GET", "/api/loans/00000000-0000-0000-0000-000000000000", me);
    expect(a.status).toBe(404);
    expect(b.status).toBe(404);
    const bodyA = await a.text();
    expect(JSON.parse(bodyA)).toEqual(await b.json());
    expect(bodyA).not.toContain("ランチ");
  });

  it("is 404 for the other person of a linked contact (the shared view is a separate API)", async () => {
    const owner = await person("貸した人");
    const counterpart = await person("借りた人");
    const contact = await createContact(owner.id, {
      linkedUserId: counterpart.id,
      consentedAt: NOW.toISOString(),
    });
    const loan = await createLoan(owner.id, contact.id);
    expect((await request("GET", `/api/loans/${loan.id}`, counterpart)).status).toBe(404);
    expect(await listLoans(counterpart)).toEqual([]);
  });
});

describe("PATCH /api/loans/:id", () => {
  it("changes only the fields that were sent, and bumps updated_at", async () => {
    const me = await person("自分");
    const contact = await createContact(me.id);
    const loan = await createLoan(me.id, contact.id, { amountYen: 3000, memo: "元のメモ" });
    const res = await request("PATCH", `/api/loans/${loan.id}`, me, { amountYen: 4500 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      amountYen: 4500,
      memo: "元のメモ",
      dueOn: loan.dueOn,
    });
    const row = await dbLoan(loan.id);
    expect(row?.updatedAt).toBe(NOW.toISOString());
  });

  it("can clear the due date and the memo with null", async () => {
    const me = await person("自分");
    const contact = await createContact(me.id);
    const loan = await createLoan(me.id, contact.id, { memo: "メモ" });
    const res = await request("PATCH", `/api/loans/${loan.id}`, me, { dueOn: null, memo: null });
    expect(await res.json()).toMatchObject({ dueOn: null, memo: null });
  });

  it("can move the loan to another of my contacts and flip the direction", async () => {
    const me = await person("自分");
    const a = await createContact(me.id, { name: "A" });
    const b = await createContact(me.id, { name: "B" });
    const loan = await createLoan(me.id, a.id);
    const res = await request("PATCH", `/api/loans/${loan.id}`, me, {
      contactId: b.id,
      direction: "borrowed",
    });
    expect(await res.json()).toMatchObject({
      contactId: b.id,
      contactName: "B",
      direction: "borrowed",
    });
  });

  describe("the due date is checked against the values after the edit", () => {
    it("rejects a due date before the stored lent date, as a dueOn error", async () => {
      const me = await person("自分");
      const loan = await createLoan(me.id, (await createContact(me.id)).id, {
        lentOn: "2026-12-01",
        dueOn: null,
      });
      const res = await request("PATCH", `/api/loans/${loan.id}`, me, { dueOn: "2026-11-30" });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: { fields: { dueOn: expect.any(String) } } });
      expect((await dbLoan(loan.id))?.dueOn).toBeNull();
    });

    it("rejects a lent date after the stored due date, as a lentOn error", async () => {
      const me = await person("自分");
      const loan = await createLoan(me.id, (await createContact(me.id)).id, {
        lentOn: "2026-12-01",
        dueOn: "2026-12-10",
      });
      const res = await request("PATCH", `/api/loans/${loan.id}`, me, { lentOn: "2026-12-11" });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: { fields: { lentOn: expect.any(String) } } });
      expect((await dbLoan(loan.id))?.lentOn).toBe("2026-12-01");
    });

    it("accepts both dates moving together, and the same day", async () => {
      const me = await person("自分");
      const loan = await createLoan(me.id, (await createContact(me.id)).id, {
        lentOn: "2026-12-01",
        dueOn: "2026-12-10",
      });
      const moved = await request("PATCH", `/api/loans/${loan.id}`, me, {
        lentOn: "2026-12-20",
        dueOn: "2026-12-25",
      });
      expect(moved.status).toBe(200);
      const same = await request("PATCH", `/api/loans/${loan.id}`, me, { dueOn: "2026-12-20" });
      expect(same.status).toBe(200);
    });
  });

  it("rejects an empty change and invalid values", async () => {
    const me = await person("自分");
    const loan = await createLoan(me.id, (await createContact(me.id)).id);
    expect((await request("PATCH", `/api/loans/${loan.id}`, me, {})).status).toBe(400);
    expect((await request("PATCH", `/api/loans/${loan.id}`, me, "not json")).status).toBe(400);
    for (const bad of [
      { amountYen: 0 },
      { amountYen: 10_000_001 },
      { direction: "x" },
      { lentOn: "2026-02-30" },
    ]) {
      expect((await request("PATCH", `/api/loans/${loan.id}`, me, bad)).status).toBe(400);
    }
    expect((await dbLoan(loan.id))?.amountYen).toBe(3000);
  });

  it("ignores owner, returned time and kind in the body", async () => {
    const me = await person("自分");
    const other = await person("他人");
    const loan = await createLoan(me.id, (await createContact(me.id)).id);
    const res = await request("PATCH", `/api/loans/${loan.id}`, me, {
      memo: "変更",
      ownerUserId: other.id,
      returnedAt: NOW.toISOString(),
      kind: "item",
    });
    expect(res.status).toBe(200);
    expect(await dbLoan(loan.id)).toMatchObject({
      ownerUserId: me.id,
      returnedAt: null,
      kind: "money",
      memo: "変更",
    });
  });

  it("is 404 for another user's loan and leaves it unchanged", async () => {
    const me = await person("自分");
    const other = await person("他人");
    const loan = await createLoan(other.id, (await createContact(other.id)).id, {
      amountYen: 3000,
    });
    const res = await request("PATCH", `/api/loans/${loan.id}`, me, { amountYen: 1 });
    expect(res.status).toBe(404);
    expect((await dbLoan(loan.id))?.amountYen).toBe(3000);
  });

  it("is 404 when moving my loan to someone else's contact, and leaves it unchanged", async () => {
    const me = await person("自分");
    const other = await person("他人");
    const mine = await createContact(me.id);
    const theirs = await createContact(other.id);
    const loan = await createLoan(me.id, mine.id);
    const res = await request("PATCH", `/api/loans/${loan.id}`, me, { contactId: theirs.id });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: "contact_not_found" } });
    expect((await dbLoan(loan.id))?.contactId).toBe(mine.id);
  });

  it("is 404 for the other person of a linked contact", async () => {
    const owner = await person("貸した人");
    const counterpart = await person("借りた人");
    const contact = await createContact(owner.id, { linkedUserId: counterpart.id });
    const loan = await createLoan(owner.id, contact.id, { amountYen: 3000 });
    expect(
      (await request("PATCH", `/api/loans/${loan.id}`, counterpart, { amountYen: 1 })).status,
    ).toBe(404);
    expect((await dbLoan(loan.id))?.amountYen).toBe(3000);
  });

  it("does not touch notifications: a changed due date leaves planned items as they are", async () => {
    const me = await person("自分");
    const borrower = await person("借りた人");
    const contact = await createContact(me.id, { linkedUserId: borrower.id });
    const loan = await createLoan(me.id, contact.id, { dueOn: "2026-12-10" });
    const delivery = await createDelivery(borrower.id, "2026-12-11");
    await createItem(delivery.id, loan.id, {
      dueOn: "2026-12-10",
      dayOffset: 1,
      audience: "borrower",
    });

    await request("PATCH", `/api/loans/${loan.id}`, me, { dueOn: "2026-12-30" });
    const items = await testDb().select().from(notificationItems);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ status: "planned", dueOn: "2026-12-10" });
  });
});

describe("DELETE /api/loans/:id", () => {
  it("deletes my loan with 204, and its notification history with it", async () => {
    const me = await person("自分");
    const borrower = await person("借りた人");
    const contact = await createContact(me.id, { linkedUserId: borrower.id });
    const loan = await createLoan(me.id, contact.id);
    const delivery = await createDelivery(borrower.id, "2026-12-11");
    await createItem(delivery.id, loan.id, { audience: "borrower" });

    const res = await request("DELETE", `/api/loans/${loan.id}`, me);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(await dbLoan(loan.id)).toBeUndefined();
    expect(await testDb().select().from(notificationItems)).toHaveLength(0);
  });

  it("then lets the contact be deleted", async () => {
    const me = await person("自分");
    const contact = await createContact(me.id);
    const loan = await createLoan(me.id, contact.id);
    expect((await request("DELETE", `/api/contacts/${contact.id}`, me)).status).toBe(409);
    await request("DELETE", `/api/loans/${loan.id}`, me);
    expect((await request("DELETE", `/api/contacts/${contact.id}`, me)).status).toBe(204);
  });

  it("is 404 for another user's loan, which stays intact", async () => {
    const me = await person("自分");
    const other = await person("他人");
    const loan = await createLoan(other.id, (await createContact(other.id)).id);
    const a = await request("DELETE", `/api/loans/${loan.id}`, me);
    const b = await request("DELETE", "/api/loans/unknown", me);
    expect(a.status).toBe(404);
    expect(await a.json()).toEqual(await b.json());
    expect(await dbLoan(loan.id)).toBeDefined();
  });

  it("is 404 for the other person of a linked contact, and the second time", async () => {
    const owner = await person("貸した人");
    const counterpart = await person("借りた人");
    const contact = await createContact(owner.id, { linkedUserId: counterpart.id });
    const loan = await createLoan(owner.id, contact.id);
    expect((await request("DELETE", `/api/loans/${loan.id}`, counterpart)).status).toBe(404);
    expect(await dbLoan(loan.id)).toBeDefined();
    expect((await request("DELETE", `/api/loans/${loan.id}`, owner)).status).toBe(204);
    expect((await request("DELETE", `/api/loans/${loan.id}`, owner)).status).toBe(404);
  });
});

describe("marking a loan returned", () => {
  it("POST sets the returned time to now and moves it between the tabs", async () => {
    const me = await person("自分");
    const loan = await createLoan(me.id, (await createContact(me.id)).id, { dueOn: "2026-12-01" });
    expect((await listLoans(me, "?status=open"))[0]?.isOverdue).toBe(true);

    const res = await request("POST", `/api/loans/${loan.id}/return`, me);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      id: loan.id,
      returnedAt: NOW.toISOString(),
      isOverdue: false,
    });
    expect(await listLoans(me, "?status=open")).toEqual([]);
    expect(await listLoans(me, "?status=returned")).toHaveLength(1);
  });

  it("is idempotent: a second POST keeps the first returned time", async () => {
    const me = await person("自分");
    const loan = await createLoan(me.id, (await createContact(me.id)).id);
    await request("POST", `/api/loans/${loan.id}/return`, me);
    clock = new Date("2026-12-13T00:00:00Z");
    const again = await request("POST", `/api/loans/${loan.id}/return`, me);
    expect(again.status).toBe(200);
    expect(((await again.json()) as LoanJson).returnedAt).toBe(NOW.toISOString());
  });

  it("DELETE undoes it, and is idempotent too", async () => {
    const me = await person("自分");
    const loan = await createLoan(me.id, (await createContact(me.id)).id, {
      returnedAt: NOW.toISOString(),
    });
    const undone = await request("DELETE", `/api/loans/${loan.id}/return`, me);
    expect(undone.status).toBe(200);
    expect(await undone.json()).toMatchObject({ returnedAt: null });
    const again = await request("DELETE", `/api/loans/${loan.id}/return`, me);
    expect(again.status).toBe(200);
    expect(await listLoans(me, "?status=open")).toHaveLength(1);
  });

  it("is 404 for another user's loan in both directions, changing nothing", async () => {
    const me = await person("自分");
    const other = await person("他人");
    const open = await createLoan(other.id, (await createContact(other.id)).id);
    const done = await createLoan(other.id, (await createContact(other.id)).id, {
      returnedAt: NOW.toISOString(),
    });
    expect((await request("POST", `/api/loans/${open.id}/return`, me)).status).toBe(404);
    expect((await request("DELETE", `/api/loans/${done.id}/return`, me)).status).toBe(404);
    expect((await dbLoan(open.id))?.returnedAt).toBeNull();
    expect((await dbLoan(done.id))?.returnedAt).toBe(NOW.toISOString());
  });

  it("is 404 for the other person of a linked contact", async () => {
    const owner = await person("貸した人");
    const counterpart = await person("借りた人");
    const contact = await createContact(owner.id, { linkedUserId: counterpart.id });
    const loan = await createLoan(owner.id, contact.id);
    expect((await request("POST", `/api/loans/${loan.id}/return`, counterpart)).status).toBe(404);
    expect((await dbLoan(loan.id))?.returnedAt).toBeNull();
  });

  it("does not touch notifications", async () => {
    const me = await person("自分");
    const borrower = await person("借りた人");
    const contact = await createContact(me.id, { linkedUserId: borrower.id });
    const loan = await createLoan(me.id, contact.id);
    const delivery = await createDelivery(borrower.id, "2026-12-11");
    await createItem(delivery.id, loan.id, { audience: "borrower" });
    await request("POST", `/api/loans/${loan.id}/return`, me);
    const [item] = await testDb().select().from(notificationItems);
    expect(item?.status).toBe("planned");
  });
});

describe("responses and logs", () => {
  it("are marked no-store", async () => {
    const me = await person("自分");
    expect((await request("GET", "/api/loans", me)).headers.get("cache-control")).toBe("no-store");
  });

  it("never log names, memos, amounts or IDs, on success or on failure", async () => {
    const me = await person("自分");
    const other = await person("他人");
    const mine = await createContact(me.id, { name: "秘密の呼び名" });
    const theirs = await createContact(other.id, { name: "他人の秘密の呼び名" });
    const theirLoan = await createLoan(other.id, theirs.id, { memo: "他人の秘密のメモ" });

    const created = await request(
      "POST",
      "/api/loans",
      me,
      validBody(mine.id, { memo: "秘密のメモ", amountYen: 7777777 }),
    );
    const { id } = (await created.json()) as LoanJson;
    await request("GET", "/api/loans", me);
    await request("GET", `/api/loans/${id}`, me);
    await request("PATCH", `/api/loans/${id}`, me, { memo: "秘密の新しいメモ" });
    await request("PATCH", `/api/loans/${theirLoan.id}`, me, { memo: "乗っ取り" });
    await request("POST", `/api/loans/${id}/return`, me);
    await request("DELETE", `/api/loans/${id}/return`, me);
    await request(
      "POST",
      "/api/loans",
      me,
      validBody(mine.id, { amountYen: 0, memo: "秘密のエラーメモ" }),
    );
    await request("POST", "/api/loans", me, validBody(theirs.id));
    await request("DELETE", `/api/loans/${theirLoan.id}`, me);
    await request("DELETE", `/api/loans/${id}`, me);

    const output = logged.join("\n");
    for (const secret of [
      "秘密",
      "7777777",
      me.id,
      other.id,
      id,
      theirLoan.id,
      mine.id,
      theirs.id,
    ]) {
      expect(output).not.toContain(secret);
    }
  });
});
