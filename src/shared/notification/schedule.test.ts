import { describe, expect, it } from "vitest";
import { toJstDate } from "./jst-date";
import { dayOffset, isNotifyDay } from "./schedule";

describe("dayOffset (today minus the due date, in whole days)", () => {
  it.each([
    ["2026-11-20", "2026-11-20", 0],
    ["2026-11-20", "2026-11-19", -1], // the day before the due date
    ["2026-11-20", "2026-11-18", -2],
    ["2026-11-20", "2026-11-21", 1],
    ["2026-11-20", "2026-11-23", 3],
    ["2026-11-20", "2026-11-27", 7],
    ["2026-11-20", "2026-12-04", 14],
    ["2026-11-20", "2026-12-11", 21],
  ])("due %s, today %s -> %d", (dueOn, today, expected) => {
    expect(dayOffset(dueOn, today)).toBe(expected);
  });

  it("counts across the end of a month, a year and a leap day", () => {
    expect(dayOffset("2026-01-31", "2026-02-01")).toBe(1);
    expect(dayOffset("2026-12-31", "2027-01-01")).toBe(1);
    expect(dayOffset("2026-12-30", "2027-01-02")).toBe(3);
    expect(dayOffset("2028-02-28", "2028-03-01")).toBe(2); // 2028 has a Feb 29
    expect(dayOffset("2027-02-28", "2027-03-01")).toBe(1); // 2027 does not
    expect(dayOffset("2028-02-29", "2028-03-07")).toBe(7);
    expect(dayOffset("2026-01-01", "2027-01-01")).toBe(365);
    expect(dayOffset("2028-01-01", "2029-01-01")).toBe(366);
  });

  it("every day from -2 to 21 comes out as a whole number", () => {
    for (let d = -2; d <= 21; d++) {
      const today = new Date(Date.parse("2026-11-20T00:00:00Z") + d * 86_400_000)
        .toISOString()
        .slice(0, 10);
      expect(dayOffset("2026-11-20", today)).toBe(d);
    }
  });

  it("is the negative when the two dates are swapped", () => {
    expect(dayOffset("2026-12-31", "2026-11-20")).toBe(-dayOffset("2026-11-20", "2026-12-31"));
  });

  it.each([
    "",
    "2026-12-7",
    "2026/12/07",
    "2026-02-30",
    "2026-13-01",
    "2026-12-07T00:00:00Z",
    " 2026-12-07",
  ])("refuses %j as the due date (not a real date)", (bad) => {
    expect(() => dayOffset(bad, "2026-12-07")).toThrow(RangeError);
    expect(() => dayOffset("2026-12-07", bad)).toThrow(RangeError);
  });
});

describe("isNotifyDay", () => {
  it("is true the day before, 1, 3 and 7 days after, and every 7 days after that", () => {
    const days = [];
    for (let d = -30; d <= 60; d++) if (isNotifyDay(d)) days.push(d);
    expect(days).toEqual([-1, 1, 3, 7, 14, 21, 28, 35, 42, 49, 56]);
  });

  it.each([-2, 0, 2, 4, 5, 6, 8, 9, 13, 15, 20, 22])("is false for %d", (d) => {
    expect(isNotifyDay(d)).toBe(false);
  });

  it.each([-7, -14, -3, -100])(
    "is false before the due date, whatever the multiple of 7 (%d)",
    (d) => {
      expect(isNotifyDay(d)).toBe(false);
    },
  );

  it.each([Number.NaN, Number.POSITIVE_INFINITY, 1.5, 7.5, 14.000001])("is false for %s", (d) => {
    expect(isNotifyDay(d)).toBe(false);
  });

  it("keeps going every 7 days for a long time", () => {
    expect(isNotifyDay(365 + 1)).toBe(false); // 366 = 7 x 52 + 2
    expect(isNotifyDay(364)).toBe(true); // 7 x 52
    expect(isNotifyDay(700)).toBe(true);
  });
});

describe("with the JST date (the boundary of the notification day)", () => {
  // The Cron runs at 00:00 UTC = 09:00 JST. JST midnight is 15:00 UTC.
  const offsetAt = (dueOn: string, utc: string) => dayOffset(dueOn, toJstDate(new Date(utc)));

  it("the day changes at 15:00:00 UTC, one second after 14:59:59", () => {
    expect(offsetAt("2026-11-20", "2026-11-22T14:59:59Z")).toBe(2);
    expect(offsetAt("2026-11-20", "2026-11-22T15:00:00Z")).toBe(3);
    expect(isNotifyDay(offsetAt("2026-11-20", "2026-11-22T14:59:59Z"))).toBe(false);
    expect(isNotifyDay(offsetAt("2026-11-20", "2026-11-22T15:00:00Z"))).toBe(true);
  });

  it("the 9:00 JST Cron is always on the JST date of that morning", () => {
    expect(offsetAt("2026-11-20", "2026-11-23T00:00:00Z")).toBe(3);
    expect(offsetAt("2026-12-31", "2027-01-03T00:00:00Z")).toBe(3);
    expect(offsetAt("2028-02-26", "2028-02-29T00:00:00Z")).toBe(3);
  });

  it("the day before the due date is a notify day from JST midnight", () => {
    expect(isNotifyDay(offsetAt("2026-11-20", "2026-11-18T15:00:00Z"))).toBe(true); // 11-19 JST
    expect(isNotifyDay(offsetAt("2026-11-20", "2026-11-18T14:59:59Z"))).toBe(false); // 11-18 JST
  });
});
