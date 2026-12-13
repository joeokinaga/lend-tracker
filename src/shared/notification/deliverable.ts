import type { Audience } from "./audience";

// The check made right before a message is sent (docs/DESIGN.md section 7, step 4): is this
// planned item still something the person should be told? The plan is made at 9:00 and a message
// can go out up to 90 minutes later, and a loan can be returned, edited or deleted, or a
// counterpart can mute or unlink, in between. Pure: everything it needs is in the argument.

export type DeliverableCheck = {
  audience: Audience;
  /** The due date the item was planned with. */
  plannedDueOn: string;
  /** The loan as it is now. */
  loan: {
    ownerUserId: string;
    direction: "lent" | "borrowed";
    dueOn: string | null;
    returnedAt: string | null;
  };
  /** The loan's contact as it is now. */
  contact: {
    linkedUserId: string | null;
    consentedAt: string | null;
    mutedAt: string | null;
  };
  recipient: { userId: string; isFriend: boolean };
};

/**
 * True if the item may still be sent to `recipient`. Each rule below is one reason to cancel:
 * - the loan was returned, or its due date changed (a changed date is a new item, planned later);
 * - the recipient is not a friend of the official account (LINE would answer 200 but deliver
 *   nothing, and the app would then show "notified" for a message nobody got);
 * - for a message to the counterpart: they must still be linked, have agreed, and not have muted;
 * - for a message to the lender or the borrower themselves: the record must still be theirs, in
 *   the direction the message was written for.
 */
export function isStillDeliverable(check: DeliverableCheck): boolean {
  const { loan, contact, recipient } = check;
  if (loan.returnedAt !== null) return false;
  if (loan.dueOn !== check.plannedDueOn) return false;
  if (!recipient.isFriend) return false;

  switch (check.audience) {
    case "borrower":
      return (
        loan.direction === "lent" &&
        contact.linkedUserId === recipient.userId &&
        contact.consentedAt !== null &&
        contact.mutedAt === null
      );
    case "forward":
      return loan.direction === "lent" && loan.ownerUserId === recipient.userId;
    case "self":
      return loan.direction === "borrowed" && loan.ownerUserId === recipient.userId;
  }
}
