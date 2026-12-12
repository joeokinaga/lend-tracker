import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { contacts, loans, users } from "../db/schema";

// The view of the person on the other side of a contact (the borrower who accepted an invitation).
// DESIGN.md §5: they may only READ loans addressed to them, and see a limited set of fields.
//
// Every function takes `counterpartUserId` and puts `contacts.linked_user_id = counterpartUserId`
// in the WHERE clause. That is the opposite direction of the owner's repositories (which filter
// on `owner_user_id`), so the two sets of data cannot be reached through each other.
//
// What the counterpart must NOT see (the lender's memo, the lender's name for this contact, the
// lender's LINE ID, notification history, ...) is kept out structurally: queries select the
// allowed columns by name instead of whole rows, so those values never leave this file.

export type SharedLoan = {
  id: string;
  contactId: string;
  lenderName: string;
  amountYen: number | null;
  lentOn: string;
  dueOn: string | null;
  returnedAt: string | null;
};

export type SharedLink = {
  contactId: string;
  lenderName: string;
  mutedAt: string | null;
};

/**
 * Loans the lender recorded as lent to this person ("addressed to me"). Loans the lender recorded
 * as BORROWED from this person are the lender's own debts, not something addressed to them.
 * Open loans first (soonest due first, no due date last), then returned ones.
 */
export function listSharedLoans(db: Db, counterpartUserId: string): Promise<SharedLoan[]> {
  return db
    .select({
      id: loans.id,
      contactId: loans.contactId,
      lenderName: users.displayName,
      amountYen: loans.amountYen,
      lentOn: loans.lentOn,
      dueOn: loans.dueOn,
      returnedAt: loans.returnedAt,
    })
    .from(loans)
    .innerJoin(contacts, eq(contacts.id, loans.contactId))
    .innerJoin(users, eq(users.id, contacts.ownerUserId))
    .where(and(eq(contacts.linkedUserId, counterpartUserId), eq(loans.direction, "lent")))
    .orderBy(
      sql`${loans.returnedAt} IS NOT NULL`,
      sql`${loans.dueOn} IS NULL`,
      asc(loans.dueOn),
      asc(loans.lentOn),
      asc(loans.createdAt),
      asc(loans.id),
    );
}

/** The people who linked this person as their contact, with whether notifications are muted. */
export function listSharedLinks(db: Db, counterpartUserId: string): Promise<SharedLink[]> {
  return db
    .select({
      contactId: contacts.id,
      lenderName: users.displayName,
      mutedAt: contacts.mutedAt,
    })
    .from(contacts)
    .innerJoin(users, eq(users.id, contacts.ownerUserId))
    .where(eq(contacts.linkedUserId, counterpartUserId))
    .orderBy(asc(users.displayName), asc(contacts.id));
}

/**
 * Stops (`mutedAt` = a time) or resumes (`null`) notifications for this link. Only an actual
 * change is written, so muting twice keeps the first time. True if the person has this link,
 * whether or not anything changed.
 */
export async function setMuted(
  db: Db,
  counterpartUserId: string,
  contactId: string,
  mutedAt: Date | null,
  now: Date,
): Promise<boolean> {
  await db
    .update(contacts)
    .set({ mutedAt: mutedAt ? mutedAt.toISOString() : null, updatedAt: now.toISOString() })
    .where(
      and(
        eq(contacts.id, contactId),
        eq(contacts.linkedUserId, counterpartUserId),
        mutedAt ? isNull(contacts.mutedAt) : isNotNull(contacts.mutedAt),
      ),
    );
  const [row] = await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.id, contactId), eq(contacts.linkedUserId, counterpartUserId)))
    .limit(1);
  return row !== undefined;
}

/**
 * Ends the link from the counterpart's side. The lender's contact and loans stay (they are the
 * lender's records); everything that identifies this person goes: the link itself, when they
 * agreed, and when they muted. The foreign key's SET NULL only handles `linked_user_id`, so all
 * four columns are cleared in this one statement (same reasoning as account deletion).
 * After this the lender can issue a new invitation for the contact. True if the link existed.
 */
export async function unlink(
  db: Db,
  counterpartUserId: string,
  contactId: string,
  now: Date,
): Promise<boolean> {
  const rows = await db
    .update(contacts)
    .set({
      linkedUserId: null,
      linkedAt: null,
      consentedAt: null,
      mutedAt: null,
      updatedAt: now.toISOString(),
    })
    .where(and(eq(contacts.id, contactId), eq(contacts.linkedUserId, counterpartUserId)))
    .returning({ id: contacts.id });
  return rows.length > 0;
}
