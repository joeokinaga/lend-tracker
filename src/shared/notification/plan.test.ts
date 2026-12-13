import { describe, expect, it } from "vitest";
import type { ContactLink } from "./audience";
import { toJstDate } from "./jst-date";
import { itemKey, type PlanLoan, planDeliveries } from "./plan";

const TODAY = "2026-11-23";
const link = (overrides: Partial<ContactLink> = {}): ContactLink => ({
  userId: "borrower-1",
  isFriend: true,
  consentedAt: "2026-11-01T00:00:00.000Z",
  mutedAt: null,
  ...overrides,
});

let seq = 0;
/** A loan lent by "owner-1" to an unlinked contact, due `daysAgo` days before TODAY. */
const loan = (overrides: Partial<PlanLoan> & { daysAgo?: number } = {}): PlanLoan => {
  const { daysAgo, ...rest } = overrides;
  const due = new Date(Date.parse(`${TODAY}T00:00:00Z`) - (daysAgo ?? 3) * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return {
    id: `loan-${++seq}`,
    ownerUserId: "owner-1",
    ownerName: "山田太郎",
    contactId: "contact-1",
    contactName: "ケンタ",
    direction: "lent",
    amountYen: 3000,
    dueOn: due,
    returnedAt: null,
    link: null,
    ...rest,
  };
};

describe("which loans are in the plan", () => {
  it("is empty when there are no loans", () => {
    expect(planDeliveries([], TODAY)).toEqual([]);
  });

  it.each([
    [-1, true],
    [0, false],
    [1, true],
    [2, false],
    [3, true],
    [4, false],
    [5, false],
    [6, false],
    [7, true],
    [8, false],
    [13, false],
    [14, true],
    [21, true],
    [28, true],
    [-2, false],
  ])("a loan %d days past its due date: %s", (daysAgo, included) => {
    const plans = planDeliveries([loan({ daysAgo })], TODAY);
    expect(plans.length > 0).toBe(included);
  });

  it("leaves out a loan that is returned, however late", () => {
    expect(planDeliveries([loan({ returnedAt: "2026-11-21T00:00:00.000Z" })], TODAY)).toEqual([]);
  });

  it("leaves out a loan without a due date", () => {
    expect(planDeliveries([loan({ dueOn: null })], TODAY)).toEqual([]);
  });

  it("leaves out an item that is already planned (the same loan, due date and day offset)", () => {
    const l = loan({ daysAgo: 3 });
    expect(planDeliveries([l], TODAY, new Set([itemKey(l.id, l.dueOn as string, 3)]))).toEqual([]);
  });

  it("a changed due date is a new item even for the same loan and offset", () => {
    const l = loan({ daysAgo: 3 });
    const oldDue = "2026-10-01"; // an earlier plan was made for an older due date
    const plans = planDeliveries([l], TODAY, new Set([itemKey(l.id, oldDue, 3)]));
    expect(plans[0]?.items).toHaveLength(1);
  });

  it("a different day offset of the same loan is a different item", () => {
    const l = loan({ daysAgo: 7 });
    expect(planDeliveries([l], TODAY, new Set([itemKey(l.id, l.dueOn as string, 3)]))).toHaveLength(
      1,
    );
  });

  it("only skips the planned loan, not the others", () => {
    const a = loan({ daysAgo: 3 });
    const b = loan({ daysAgo: 3 });
    const plans = planDeliveries([a, b], TODAY, new Set([itemKey(a.id, a.dueOn as string, 3)]));
    expect(plans[0]?.items.map((i) => i.loanId)).toEqual([b.id]);
  });

  it("each item records its due date and its offset", () => {
    const [plan] = planDeliveries([loan({ daysAgo: 7 })], TODAY);
    expect(plan?.items[0]).toMatchObject({ dueOn: "2026-11-16", dayOffset: 7 });
  });

  it("refuses a 'today' that is not a real date", () => {
    expect(() => planDeliveries([loan()], "2026-11-31")).toThrow(RangeError);
    expect(() => planDeliveries([loan()], "2026-11-23T00:00:00Z")).toThrow(RangeError);
  });
});

describe("who gets which message", () => {
  it("a loan lent to someone who is not linked goes to the owner as a forward", () => {
    const [plan] = planDeliveries([loan()], TODAY);
    expect(plan).toMatchObject({ recipientUserId: "owner-1" });
    expect(plan?.items[0]).toMatchObject({
      audience: "forward",
      partyId: "contact-1",
      partyName: "ケンタ",
    });
  });

  it("a loan lent to a linked, agreeing, friendly, unmuted borrower goes to the borrower, naming the lender", () => {
    const [plan] = planDeliveries([loan({ link: link() })], TODAY);
    expect(plan).toMatchObject({ recipientUserId: "borrower-1" });
    expect(plan?.items[0]).toMatchObject({
      audience: "borrower",
      partyId: "owner-1",
      partyName: "山田太郎",
    });
  });

  it.each<[string, Partial<ContactLink>]>([
    ["not agreed", { consentedAt: null }],
    ["not a friend", { isFriend: false }],
    ["muted", { mutedAt: "2026-11-22T00:00:00.000Z" }],
  ])("falls back to the owner when the borrower is %s", (_why, override) => {
    const [plan] = planDeliveries([loan({ link: link(override) })], TODAY);
    expect(plan?.recipientUserId).toBe("owner-1");
    expect(plan?.items[0]?.audience).toBe("forward");
  });

  it("a loan the owner borrowed is a reminder to the owner, naming the contact", () => {
    const [plan] = planDeliveries([loan({ direction: "borrowed", link: link() })], TODAY);
    expect(plan?.recipientUserId).toBe("owner-1");
    expect(plan?.items[0]).toMatchObject({
      audience: "self",
      partyId: "contact-1",
      partyName: "ケンタ",
    });
  });
});

describe("one plan per recipient", () => {
  it("puts every loan of one recipient in one plan", () => {
    const plans = planDeliveries(
      [loan(), loan({ amountYen: 5000 }), loan({ contactId: "contact-2", contactName: "ハナコ" })],
      TODAY,
    );
    expect(plans).toHaveLength(1);
    expect(plans[0]?.items).toHaveLength(3);
  });

  it("a person who lent and also borrowed, and is also a borrower of someone else, gets ONE plan with all three kinds", () => {
    const plans = planDeliveries(
      [
        loan({
          ownerUserId: "me",
          ownerName: "私",
          contactId: "c-a",
          contactName: "Aさん",
          direction: "lent",
        }), // forward
        loan({
          ownerUserId: "me",
          ownerName: "私",
          contactId: "c-b",
          contactName: "Bさん",
          direction: "borrowed",
        }), // self
        loan({
          ownerUserId: "lender",
          ownerName: "貸主",
          contactId: "c-c",
          contactName: "私の名前",
          link: link({ userId: "me" }),
        }), // borrower
      ],
      TODAY,
    );
    expect(plans.map((p) => p.recipientUserId)).toEqual(["me"]);
    expect(plans[0]?.items.map((i) => i.audience)).toEqual(["self", "borrower", "forward"]);
  });

  it("separates different recipients, in a fixed order", () => {
    const plans = planDeliveries(
      [
        loan({ ownerUserId: "z-owner" }),
        loan({ ownerUserId: "a-owner" }),
        loan({ link: link({ userId: "m-borrower" }) }),
      ],
      TODAY,
    );
    expect(plans.map((p) => p.recipientUserId)).toEqual(["a-owner", "m-borrower", "z-owner"]);
  });

  it("lists items what-you-owe first, then what is owed to you, then by name", () => {
    const plans = planDeliveries(
      [
        loan({ contactName: "ゼット", contactId: "c3" }),
        loan({ contactName: "エー", contactId: "c1", direction: "borrowed" }),
        loan({ contactName: "ビー", contactId: "c2" }),
      ],
      TODAY,
    );
    expect(plans[0]?.items.map((i) => [i.audience, i.partyName])).toEqual([
      ["self", "エー"],
      ["forward", "ゼット"], // names are compared as plain text, so ゼ comes before ビ
      ["forward", "ビー"],
    ]);
  });
});

describe("purity", () => {
  it("does not change the loans or the set it is given", () => {
    const loans = [loan(), loan({ link: link() }), loan({ daysAgo: 99 })];
    const planned = new Set<string>(["x"]);
    const before = JSON.stringify(loans);
    for (const l of loans) Object.freeze(l);
    Object.freeze(loans);
    planDeliveries(loans, TODAY, planned);
    expect(JSON.stringify(loans)).toBe(before);
    expect([...planned]).toEqual(["x"]);
  });

  it("gives the same plan whatever order the loans come in", () => {
    const loans = [
      loan({ amountYen: 1, link: link() }),
      loan({ amountYen: 2, contactId: "c2", contactName: "ハナコ" }),
      loan({ amountYen: 3, direction: "borrowed" }),
      loan({ amountYen: 4, ownerUserId: "owner-2", ownerName: "二人目" }),
    ];
    const key = (list: PlanLoan[]) =>
      JSON.stringify(
        planDeliveries(list, TODAY).map((p) => [p.recipientUserId, p.items.map((i) => i.loanId)]),
      );
    expect(key([...loans].reverse())).toBe(key(loans));
  });
});

describe("with the JST date (the boundary)", () => {
  const due = "2026-11-20";
  const plansAt = (utc: string) => planDeliveries([loan({ dueOn: due })], toJstDate(new Date(utc)));

  it("a loan due 11-20 is notified from JST midnight of 11-23 (15:00 UTC on the 22nd), not before", () => {
    expect(plansAt("2026-11-22T14:59:59Z")).toEqual([]); // 11-22 JST: 2 days past
    expect(plansAt("2026-11-22T15:00:00Z")).toHaveLength(1); // 11-23 JST: 3 days past
  });

  it("the 9:00 JST Cron (00:00 UTC) decides on the JST date of that morning", () => {
    expect(plansAt("2026-11-23T00:00:00Z")).toHaveLength(1);
    expect(plansAt("2026-11-24T00:00:00Z")).toEqual([]); // 4 days
    expect(plansAt("2026-11-27T00:00:00Z")).toHaveLength(1); // 7 days
  });

  it("works across a year end and a leap day", () => {
    expect(
      planDeliveries([loan({ dueOn: "2026-12-31" })], toJstDate(new Date("2027-01-03T00:00:00Z"))),
    ).toHaveLength(1);
    expect(
      planDeliveries([loan({ dueOn: "2028-02-26" })], toJstDate(new Date("2028-02-29T00:00:00Z"))),
    ).toHaveLength(1);
  });
});
