import { describe, expect, it } from "vitest";
import { isLoanOverdue } from "./overdue";

const TODAY = "2026-12-12";
const open = (dueOn: string | null) => ({ dueOn, returnedAt: null });

describe("isLoanOverdue", () => {
  it("is overdue from the day after the due date", () => {
    expect(isLoanOverdue(open("2026-12-11"), TODAY)).toBe(true);
  });

  it("is not overdue on the due date itself", () => {
    expect(isLoanOverdue(open("2026-12-12"), TODAY)).toBe(false);
  });

  it("is not overdue before the due date", () => {
    expect(isLoanOverdue(open("2026-12-13"), TODAY)).toBe(false);
  });

  it("is never overdue without a due date", () => {
    expect(isLoanOverdue(open(null), TODAY)).toBe(false);
  });

  it("is never overdue once returned, however late", () => {
    expect(
      isLoanOverdue({ dueOn: "2020-01-01", returnedAt: "2026-12-01T00:00:00.000Z" }, TODAY),
    ).toBe(false);
  });

  it("compares across month and year ends", () => {
    expect(isLoanOverdue(open("2026-11-30"), "2026-12-01")).toBe(true);
    expect(isLoanOverdue(open("2026-12-31"), "2027-01-01")).toBe(true);
    expect(isLoanOverdue(open("2027-01-01"), "2026-12-31")).toBe(false);
    expect(isLoanOverdue(open("2028-02-29"), "2028-03-01")).toBe(true);
  });
});
