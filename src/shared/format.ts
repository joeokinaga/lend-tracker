// Plain, locale-independent formatting for amounts and dates, shared by the screens and the
// notification text. Written by hand (not Intl / toLocaleString) so the output is the same in
// every runtime: tests, the Worker and the browser.

/** 3000 -> "3,000". @throws RangeError unless it is a safe, non-negative whole number. */
export function formatYen(amount: number): string {
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new RangeError("an amount in yen must be a non-negative whole number");
  }
  return String(amount).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * "2026-11-20" -> "11月20日"; the year is added ("2027年1月5日") when it is not the year of
 * `today`, so a date in another year is never ambiguous. Both are JST dates 'YYYY-MM-DD'.
 */
export function formatMonthDay(date: string, today: string): string {
  const [year, month, day] = date.split("-").map(Number);
  const [thisYear] = today.split("-").map(Number);
  return `${year === thisYear ? "" : `${year}年`}${month}月${day}日`;
}
