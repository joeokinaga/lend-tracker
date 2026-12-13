// Who a loan's reminder goes to, and in what form (docs/DESIGN.md section 3):
//
//   direction  the other person                                        goes to       kind
//   lent       linked, agreed, a friend of the account, not muted      the borrower  borrower
//   lent       anything else                                           the lender    forward
//   borrowed   any state                                               the user      self

export type Audience = "borrower" | "forward" | "self";

/** The other person of a contact, once they accepted an invitation. null if nobody did. */
export type ContactLink = {
  userId: string;
  /** Whether they are a friend of the official account (a push to a non-friend would fail). */
  isFriend: boolean;
  /** When they agreed to receive notifications. null = no consent. */
  consentedAt: string | null;
  /** When they stopped notifications. null = not stopped. */
  mutedAt: string | null;
};

export function resolveAudience(
  loan: { direction: "lent" | "borrowed" },
  link: ContactLink | null,
): Audience {
  if (loan.direction === "borrowed") return "self";
  if (link !== null && link.consentedAt !== null && link.isFriend && link.mutedAt === null) {
    return "borrower";
  }
  return "forward";
}
