import { describe, expect, it } from "vitest";
import { formatMonthDay, formatYen } from "./format";

describe("formatYen", () => {
  it.each([
    [0, "0"],
    [1, "1"],
    [999, "999"],
    [1000, "1,000"],
    [3000, "3,000"],
    [12345, "12,345"],
    [100000, "100,000"],
    [1234567, "1,234,567"],
    [10000000, "10,000,000"],
  ])("%d -> %s", (amount, expected) => {
    expect(formatYen(amount)).toBe(expected);
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53])("refuses %s", (amount) => {
    expect(() => formatYen(amount)).toThrow(RangeError);
  });
});

describe("formatMonthDay", () => {
  it("writes month and day without padding, when the year is this year", () => {
    expect(formatMonthDay("2026-11-20", "2026-11-23")).toBe("11月20日");
    expect(formatMonthDay("2026-01-05", "2026-11-23")).toBe("1月5日");
    expect(formatMonthDay("2026-12-31", "2026-12-31")).toBe("12月31日");
  });

  it("adds the year when it is not this year (never ambiguous)", () => {
    expect(formatMonthDay("2026-12-31", "2027-01-03")).toBe("2026年12月31日");
    expect(formatMonthDay("2027-01-05", "2026-12-30")).toBe("2027年1月5日");
  });

  it("handles a leap day", () => {
    expect(formatMonthDay("2028-02-29", "2028-03-01")).toBe("2月29日");
  });
});
