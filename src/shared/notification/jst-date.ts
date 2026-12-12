const JST_DATE_FORMAT = /^\d{4}-\d{2}-\d{2}$/;

/**
 * True if `value` is a real calendar date written as 'YYYY-MM-DD' (the form every JST date takes
 * in this app). Rejects other formats ('2026-12-7', '2026/12/07', date-times) and impossible
 * dates ('2026-02-30'), which would otherwise compare wrongly as strings.
 */
export function isJstDate(value: string): boolean {
  if (!JST_DATE_FORMAT.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  // An impossible month gives an invalid Date (toISOString would throw); an impossible day
  // rolls over to the next month ('2026-02-30' -> '2026-03-02').
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/**
 * The calendar date in Japan (JST, UTC+9, no daylight saving) at the instant `now`, as
 * 'YYYY-MM-DD'. JST midnight is 15:00:00 UTC of the day before: 14:59:59Z is still the old date.
 * `now` is always passed in (never read from the clock) so tests can fix it.
 * @throws RangeError if `now` is not a valid Date.
 */
export function toJstDate(now: Date): string {
  const time = now.getTime();
  if (Number.isNaN(time)) throw new RangeError("now must be a valid Date");
  return new Date(time + JST_OFFSET_MS).toISOString().slice(0, 10);
}
