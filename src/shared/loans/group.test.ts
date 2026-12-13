import { describe, expect, it } from "vitest";
import { type GroupableLoan, groupLoans } from "./group";

let seq = 0;
const loan = (overrides: Partial<GroupableLoan> = {}): GroupableLoan => ({
  id: `l${++seq}`,
  contactId: "c1",
  direction: "lent",
  dueOn: "2026-11-20",
  amountYen: 1000,
  ...overrides,
});

describe("groupLoans", () => {
  it("is empty for no loans", () => {
    expect(groupLoans([])).toEqual([]);
  });

  it("puts loans with the same contact, direction and due date together, with total and count", () => {
    const a = loan({ amountYen: 3000 });
    const b = loan({ amountYen: 5000 });
    expect(groupLoans([a, b])).toEqual([
      {
        contactId: "c1",
        direction: "lent",
        dueOn: "2026-11-20",
        loans: [a, b],
        totalYen: 8000,
        count: 2,
      },
    ]);
  });

  it("keeps lent and borrowed apart: no netting, no balance", () => {
    const groups = groupLoans([
      loan({ direction: "lent", amountYen: 3000 }),
      loan({ direction: "borrowed", amountYen: 2000 }),
    ]);
    expect(groups.map((g) => [g.direction, g.totalYen, g.count])).toEqual([
      ["lent", 3000, 1],
      ["borrowed", 2000, 1],
    ]);
  });

  it("keeps different contacts apart", () => {
    const groups = groupLoans([loan({ contactId: "c1" }), loan({ contactId: "c2" })]);
    expect(groups.map((g) => g.contactId)).toEqual(["c1", "c2"]);
  });

  it("keeps different due dates apart, even one day apart", () => {
    const groups = groupLoans([loan({ dueOn: "2026-11-20" }), loan({ dueOn: "2026-11-21" })]);
    expect(groups.map((g) => g.dueOn)).toEqual(["2026-11-20", "2026-11-21"]);
  });

  describe("loans without a due date", () => {
    it("are grouped together", () => {
      const groups = groupLoans([
        loan({ dueOn: null, amountYen: 100 }),
        loan({ dueOn: null, amountYen: 200 }),
      ]);
      expect(groups).toHaveLength(1);
      expect(groups[0]).toMatchObject({ dueOn: null, totalYen: 300, count: 2 });
    });

    it("are never grouped with a dated loan", () => {
      const groups = groupLoans([
        loan({ dueOn: null }),
        loan({ dueOn: "2026-11-20" }),
        loan({ dueOn: null }),
      ]);
      expect(groups.map((g) => [g.dueOn, g.count])).toEqual([
        ["2026-11-20", 1],
        [null, 2],
      ]);
    });
  });

  it("does not change the array it is given, nor its loans", () => {
    const input = [
      loan({ amountYen: 1 }),
      loan({ contactId: "c0", amountYen: 2 }),
      loan({ amountYen: 3 }),
    ];
    const snapshot = JSON.stringify(input);
    Object.freeze(input);
    for (const item of input) Object.freeze(item);
    const groups = groupLoans(input);
    expect(JSON.stringify(input)).toBe(snapshot);
    expect(groups[0]?.loans).not.toBe(input); // a new array
  });

  it("lists the loans of a group in the order they were given", () => {
    const [x, y, z] = [loan({ amountYen: 3 }), loan({ amountYen: 1 }), loan({ amountYen: 2 })];
    expect(groupLoans([x, y, z])[0]?.loans).toEqual([x, y, z]);
  });

  it("orders groups by contact, then lent before borrowed, then earliest due date, no date last", () => {
    const groups = groupLoans([
      loan({ contactId: "b", direction: "lent", dueOn: null }),
      loan({ contactId: "b", direction: "borrowed", dueOn: "2026-01-01" }),
      loan({ contactId: "b", direction: "lent", dueOn: "2026-12-01" }),
      loan({ contactId: "a", direction: "borrowed", dueOn: "2026-05-01" }),
      loan({ contactId: "b", direction: "lent", dueOn: "2026-02-01" }),
      loan({ contactId: "a", direction: "lent", dueOn: "2027-01-01" }),
    ]);
    expect(groups.map((g) => [g.contactId, g.direction, g.dueOn])).toEqual([
      ["a", "lent", "2027-01-01"],
      ["a", "borrowed", "2026-05-01"],
      ["b", "lent", "2026-02-01"],
      ["b", "lent", "2026-12-01"],
      ["b", "lent", null],
      ["b", "borrowed", "2026-01-01"],
    ]);
  });

  it("gives the same groups whatever order the loans come in", () => {
    const loans = [
      loan({ contactId: "b", amountYen: 1 }),
      loan({ contactId: "a", amountYen: 2, dueOn: null }),
      loan({ contactId: "a", amountYen: 3 }),
      loan({ contactId: "b", amountYen: 4, direction: "borrowed" }),
    ];
    const summary = (list: GroupableLoan[]) =>
      groupLoans(list).map((g) => [g.contactId, g.direction, g.dueOn, g.totalYen, g.count]);
    expect(summary([...loans].reverse())).toEqual(summary(loans));
  });

  it("is not confused by IDs that look like separators", () => {
    const groups = groupLoans([
      loan({ contactId: 'a","lent', direction: "lent", dueOn: "x" }),
      loan({ contactId: "a", direction: "lent", dueOn: 'lent","x' }),
    ]);
    expect(groups).toHaveLength(2);
  });

  it("keeps extra fields of the loans (the list screen needs them)", () => {
    const rich = { ...loan(), memo: "メモ", name: "x" };
    const [group] = groupLoans([rich]);
    expect(group?.loans[0]).toBe(rich);
  });

  it("adds large amounts exactly", () => {
    const groups = groupLoans([loan({ amountYen: 10_000_000 }), loan({ amountYen: 10_000_000 })]);
    expect(groups[0]?.totalYen).toBe(20_000_000);
  });

  it("the totals of all groups add up to the total of all loans", () => {
    const loans = Array.from({ length: 50 }, (_, i) =>
      loan({
        contactId: `c${i % 4}`,
        direction: i % 3 === 0 ? "borrowed" : "lent",
        dueOn: i % 5 === 0 ? null : `2026-11-${10 + (i % 7)}`,
        amountYen: i * 100 + 1,
      }),
    );
    const groups = groupLoans(loans);
    expect(groups.reduce((sum, g) => sum + g.totalYen, 0)).toBe(
      loans.reduce((sum, l) => sum + l.amountYen, 0),
    );
    expect(groups.reduce((sum, g) => sum + g.count, 0)).toBe(loans.length);
  });
});
