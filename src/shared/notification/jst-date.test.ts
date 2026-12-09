import { describe, expect, it } from "vitest";
import { isJstDate } from "./jst-date";

describe("isJstDate", () => {
  it.each(["2026-12-07", "2026-01-01", "2026-12-31", "2028-02-29"])("accepts %s", (value) => {
    expect(isJstDate(value)).toBe(true);
  });

  it.each([
    ["", "empty"],
    ["2026-12-7", "no zero padding"],
    ["2026/12/07", "slashes"],
    ["2026-12-07T00:00:00Z", "a date-time"],
    [" 2026-12-07", "surrounding space"],
    ["2026-02-30", "a day the month does not have"],
    ["2026-02-29", "Feb 29 outside a leap year"],
    ["2026-13-01", "month 13"],
    ["2026-00-10", "month 0"],
    ["2026-12-00", "day 0"],
  ])("rejects %j (%s)", (value) => {
    expect(isJstDate(value)).toBe(false);
  });
});
