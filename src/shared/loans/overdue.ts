/**
 * A loan is overdue when it is still open, has a due date, and that date is before today.
 * Due today is NOT overdue yet: the borrower still has the whole day.
 *
 * `today` and `dueOn` are JST dates 'YYYY-MM-DD', so comparing them as strings is the same as
 * comparing the dates. `today` comes from `toJstDate(now)`; it is never read from the clock here.
 */
export function isLoanOverdue(
  loan: { dueOn: string | null; returnedAt: string | null },
  today: string,
): boolean {
  return loan.returnedAt === null && loan.dueOn !== null && loan.dueOn < today;
}
