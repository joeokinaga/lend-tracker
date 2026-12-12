import { describe, expect, it } from "vitest";
import { isJstDate, toJstDate } from "./jst-date";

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

describe("toJstDate", () => {
  it.each([
    ["2026-11-08T14:59:59Z", "2026-11-08", "one second before JST midnight"],
    ["2026-11-08T15:00:00Z", "2026-11-09", "exactly JST midnight"],
    ["2026-11-08T15:00:01Z", "2026-11-09", "one second after JST midnight"],
    ["2026-11-08T00:00:00Z", "2026-11-08", "UTC midnight is 9:00 JST (the notification time)"],
    ["2026-11-08T23:59:59Z", "2026-11-09", "end of the UTC day is already the next JST day"],
    ["2026-12-31T14:59:59Z", "2026-12-31", "last second of the year in JST"],
    ["2026-12-31T15:00:00Z", "2027-01-01", "new year in JST while UTC is still the 31st"],
    ["2026-01-31T15:00:00Z", "2026-02-01", "month end"],
    ["2028-02-28T15:00:00Z", "2028-02-29", "leap day"],
    ["2028-02-29T15:00:00Z", "2028-03-01", "day after the leap day"],
    ["2027-02-28T15:00:00Z", "2027-03-01", "no leap day in 2027"],
  ])("%s -> %s (%s)", (utc, jst) => {
    expect(toJstDate(new Date(utc))).toBe(jst);
  });

  it("always returns a date isJstDate accepts", () => {
    expect(isJstDate(toJstDate(new Date("2026-12-12T03:04:05.678Z")))).toBe(true);
  });

  it("does not depend on the machine's time zone or on milliseconds", () => {
    expect(toJstDate(new Date("2026-11-08T14:59:59.999Z"))).toBe("2026-11-08");
    expect(toJstDate(new Date(Date.UTC(2026, 10, 8, 15, 0, 0, 0)))).toBe("2026-11-09");
  });

  it("throws RangeError for an invalid Date", () => {
    expect(() => toJstDate(new Date("not a date"))).toThrow(RangeError);
  });
});
