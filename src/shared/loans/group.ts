// Showing several loans as one (docs/DESIGN.md section 11). Loans are always stored one by one;
// this only decides how they are shown and summed. Shared by the list screen and the
// notification text so that a total never differs between the two.
//
// Loans are in the same group when they have the same contact, the same direction and the same
// due date. No due date counts as a due date of its own: loans without one are grouped together
// and never with a dated loan. Money lent and money borrowed are never mixed or netted.

export type GroupableLoan = {
  id: string;
  contactId: string;
  direction: "lent" | "borrowed";
  dueOn: string | null;
  amountYen: number;
};

export type LoanGroup<T extends GroupableLoan = GroupableLoan> = {
  contactId: string;
  direction: "lent" | "borrowed";
  dueOn: string | null;
  /** The loans of this group, in the order they were given. */
  loans: T[];
  totalYen: number;
  count: number;
};

const DIRECTION_ORDER = { lent: 0, borrowed: 1 } as const;

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Groups loans by contact, direction and due date. Does not change `loans`.
 * Groups come out by contact, then lent before borrowed, then the earliest due date first with
 * "no due date" last, so the same input always gives the same output.
 */
export function groupLoans<T extends GroupableLoan>(loans: readonly T[]): LoanGroup<T>[] {
  const groups = new Map<string, LoanGroup<T>>();
  for (const loan of loans) {
    // JSON of an array: no separator character can make two different keys equal
    const key = JSON.stringify([loan.contactId, loan.direction, loan.dueOn]);
    const group = groups.get(key);
    if (group) {
      group.loans.push(loan);
      group.totalYen += loan.amountYen;
      group.count += 1;
    } else {
      groups.set(key, {
        contactId: loan.contactId,
        direction: loan.direction,
        dueOn: loan.dueOn,
        loans: [loan],
        totalYen: loan.amountYen,
        count: 1,
      });
    }
  }
  return [...groups.values()].sort(
    (a, b) =>
      compare(a.contactId, b.contactId) ||
      DIRECTION_ORDER[a.direction] - DIRECTION_ORDER[b.direction] ||
      (a.dueOn === b.dueOn
        ? 0
        : a.dueOn === null
          ? 1
          : b.dueOn === null
            ? -1
            : compare(a.dueOn, b.dueOn)),
  );
}
