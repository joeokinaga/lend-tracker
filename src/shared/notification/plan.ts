import { type Audience, type ContactLink, resolveAudience } from "./audience";
import { dayOffset, isNotifyDay } from "./schedule";

// The plan for one notification day (docs/DESIGN.md section 7): who gets a message, and which
// loans are in it. Pure: the loans, "today" and what is already planned are all passed in.

/** A loan with what the plan needs to know about its owner and its contact (one joined row). */
export type PlanLoan = {
  id: string;
  ownerUserId: string;
  ownerName: string;
  contactId: string;
  contactName: string;
  direction: "lent" | "borrowed";
  amountYen: number;
  dueOn: string | null;
  returnedAt: string | null;
  link: ContactLink | null;
};

export type PlanItem = {
  loanId: string;
  /** The loan's due date when it was planned (a changed due date is a different item). */
  dueOn: string;
  dayOffset: number;
  audience: Audience;
  /** Who the record is with: the lender (for `borrower`) or the contact (for `self` / `forward`). */
  partyId: string;
  partyName: string;
  amountYen: number;
};

export type Plan = { recipientUserId: string; items: PlanItem[] };

/** The identity of an item: one notification per loan, due date and day offset (never twice). */
export function itemKey(loanId: string, dueOn: string, offset: number): string {
  return JSON.stringify([loanId, dueOn, offset]);
}

const AUDIENCE_ORDER: Record<Audience, number> = { self: 0, borrower: 1, forward: 2 };
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The order items are listed in: what you owe first, then what is owed to you. Deterministic. */
export function compareItems(a: PlanItem, b: PlanItem): number {
  return (
    AUDIENCE_ORDER[a.audience] - AUDIENCE_ORDER[b.audience] ||
    compare(a.partyName, b.partyName) ||
    compare(a.partyId, b.partyId) ||
    compare(a.dueOn, b.dueOn) ||
    compare(a.loanId, b.loanId)
  );
}

/**
 * Who gets a message today. One plan per recipient however many loans (one message a day each).
 * A loan is in the plan only if it is not returned, has a due date, today is one of its notify
 * days, and it is not in `planned` (keys from `itemKey`) yet. Loans without a due date are never
 * notified. Does not change its arguments; the result is in a fixed order.
 *
 * @param today the JST date, from toJstDate(now)
 */
export function planDeliveries(
  loans: readonly PlanLoan[],
  today: string,
  planned: ReadonlySet<string> = new Set(),
): Plan[] {
  const byRecipient = new Map<string, PlanItem[]>();

  for (const loan of loans) {
    if (loan.returnedAt !== null || loan.dueOn === null) continue;
    const offset = dayOffset(loan.dueOn, today);
    if (!isNotifyDay(offset)) continue;
    if (planned.has(itemKey(loan.id, loan.dueOn, offset))) continue;

    const audience = resolveAudience(loan, loan.link);
    const toBorrower = audience === "borrower" && loan.link !== null;
    const recipientUserId = toBorrower && loan.link ? loan.link.userId : loan.ownerUserId;
    const item: PlanItem = {
      loanId: loan.id,
      dueOn: loan.dueOn,
      dayOffset: offset,
      audience,
      partyId: toBorrower ? loan.ownerUserId : loan.contactId,
      partyName: toBorrower ? loan.ownerName : loan.contactName,
      amountYen: loan.amountYen,
    };
    const items = byRecipient.get(recipientUserId);
    if (items) items.push(item);
    else byRecipient.set(recipientUserId, [item]);
  }

  return [...byRecipient.entries()]
    .sort(([a], [b]) => compare(a, b))
    .map(([recipientUserId, items]) => ({ recipientUserId, items: [...items].sort(compareItems) }));
}
