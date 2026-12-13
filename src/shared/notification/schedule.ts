import { isJstDate } from "./jst-date";

// When a loan is notified about (docs/DESIGN.md section 7). Both functions are pure: "today" is
// passed in (use toJstDate(now)), the clock is never read here.

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Days from the due date to today: positive once the due date has passed, 0 on the due date,
 * negative before it (-1 = the day before). Both are JST dates 'YYYY-MM-DD'; JST has no daylight
 * saving time, so a day is always 24 hours and the difference is a whole number.
 * @throws RangeError if either is not a real calendar date (a wrong format must not be
 *   compared as if it were a date).
 */
export function dayOffset(dueOn: string, today: string): number {
  if (!isJstDate(dueOn) || !isJstDate(today)) {
    throw new RangeError("dueOn and today must be real calendar dates in YYYY-MM-DD form");
  }
  return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${dueOn}T00:00:00Z`)) / DAY_MS);
}

/**
 * The days a loan is notified about, by `dayOffset`: the day before the due date (-1), then 1, 3
 * and 7 days after, and every 7 days after that (14, 21, ...) until it is returned.
 */
export function isNotifyDay(d: number): boolean {
  return d === -1 || d === 1 || d === 3 || (Number.isInteger(d) && d >= 7 && d % 7 === 0);
}
