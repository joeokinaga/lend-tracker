import { dayOffset } from "../notification/schedule";

// How a loan stands against its due date, for the list screen. The same day count the
// notifications use (dayOffset), so the screen and the reminders never disagree about "3 days
// overdue". `today` is a JST date from toJstDate(now); the clock is never read here.

export type DueStatus =
  | { kind: "returned" }
  | { kind: "none" } // no due date: never overdue, never notified
  | { kind: "overdue"; days: number } // the due date has passed (1 or more days ago)
  | { kind: "today" } // due today: still the whole day left
  | { kind: "upcoming"; days: number }; // due in `days` days (1 or more)

export function dueStatus(
  loan: { dueOn: string | null; returnedAt: string | null },
  today: string,
): DueStatus {
  if (loan.returnedAt !== null) return { kind: "returned" };
  if (loan.dueOn === null) return { kind: "none" };
  const d = dayOffset(loan.dueOn, today);
  if (d > 0) return { kind: "overdue", days: d };
  if (d === 0) return { kind: "today" };
  return { kind: "upcoming", days: -d };
}
