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
