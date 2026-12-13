import { describe, expect, it } from "vitest";
import { toJstDate } from "../notification/jst-date";
import { dueStatus } from "./due-status";
import { isLoanOverdue } from "./overdue";

const TODAY = "2026-12-12";
const open = (dueOn: string | null) => ({ dueOn, returnedAt: null });

describe("dueStatus", () => {
  it("a returned loan is returned, whatever its due date", () => {
    const returned = "2026-12-01T00:00:00.000Z";
    expect(dueStatus({ dueOn: "2020-01-01", returnedAt: returned }, TODAY)).toEqual({
      kind: "returned",
    });
    expect(dueStatus({ dueOn: null, returnedAt: returned }, TODAY)).toEqual({ kind: "returned" });
  });

  it("a loan without a due date has none", () => {
    expect(dueStatus(open(null), TODAY)).toEqual({ kind: "none" });
  });

  it.each([
    ["2026-12-11", { kind: "overdue", days: 1 }],
    ["2026-12-09", { kind: "overdue", days: 3 }],
    ["2026-11-12", { kind: "overdue", days: 30 }],
    ["2026-12-12", { kind: "today" }],
    ["2026-12-13", { kind: "upcoming", days: 1 }],
    ["2026-12-19", { kind: "upcoming", days: 7 }],
    ["2027-01-12", { kind: "upcoming", days: 31 }],
  ])("due %s", (dueOn, expected) => {
    expect(dueStatus(open(dueOn), TODAY)).toEqual(expected);
  });

  it("counts across a year end and a leap day", () => {
    expect(dueStatus(open("2026-12-31"), "2027-01-02")).toEqual({ kind: "overdue", days: 2 });
    expect(dueStatus(open("2028-02-28"), "2028-03-01")).toEqual({ kind: "overdue", days: 2 });
    expect(dueStatus(open("2028-03-01"), "2028-02-28")).toEqual({ kind: "upcoming", days: 2 });
  });

  it("agrees with isLoanOverdue for every day from 40 days before to 40 days after", () => {
    for (let offset = -40; offset <= 40; offset++) {
      const dueOn = new Date(Date.parse(`${TODAY}T00:00:00Z`) - offset * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const status = dueStatus(open(dueOn), TODAY);
      expect(status.kind === "overdue", `offset ${offset}`).toBe(isLoanOverdue(open(dueOn), TODAY));
    }
  });

  it("turns over at JST midnight (15:00 UTC), one second apart", () => {
    const at = (utc: string) => dueStatus(open("2026-12-11"), toJstDate(new Date(utc)));
    expect(at("2026-12-11T14:59:59Z")).toEqual({ kind: "today" }); // 23:59:59 JST on the 11th
    expect(at("2026-12-11T15:00:00Z")).toEqual({ kind: "overdue", days: 1 }); // 00:00:00 JST on the 12th
  });

  it("refuses a date that is not real", () => {
    expect(() => dueStatus(open("2026-02-30"), TODAY)).toThrow(RangeError);
    expect(() => dueStatus(open("2026-12-11"), "2026-12-7")).toThrow(RangeError);
  });
});
