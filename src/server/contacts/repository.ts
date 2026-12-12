import { and, asc, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { dbErrorMatches } from "../db/errors";
import { contacts } from "../db/schema";

// Every function takes `ownerUserId` and puts it in the WHERE clause (DESIGN.md §5). A contact
// that belongs to someone else is therefore simply "not found": the caller cannot tell it from
// one that does not exist.

export type ContactRow = typeof contacts.$inferSelect;

export function listContacts(db: Db, ownerUserId: string): Promise<ContactRow[]> {
  return db
    .select()
    .from(contacts)
    .where(eq(contacts.ownerUserId, ownerUserId))
    .orderBy(asc(contacts.name), asc(contacts.createdAt), asc(contacts.id));
}

export async function createContact(
  db: Db,
  ownerUserId: string,
  name: string,
): Promise<ContactRow> {
  const [row] = await db.insert(contacts).values({ ownerUserId, name }).returning();
  if (!row) throw new Error("failed to insert contact");
  return row;
}

/** The renamed contact, or null if `ownerUserId` has no contact with this ID. */
export async function renameContact(
  db: Db,
  ownerUserId: string,
  id: string,
  name: string,
  now: Date,
): Promise<ContactRow | null> {
  const [row] = await db
    .update(contacts)
    .set({ name, updatedAt: now.toISOString() })
    .where(and(eq(contacts.id, id), eq(contacts.ownerUserId, ownerUserId)))
    .returning();
  return row ?? null;
}

export type DeleteContactResult = "deleted" | "not_found" | "has_loans";

/**
 * Deletes the contact (its invites go with it). Loans keep a contact alive: the composite foreign
 * key from loans is NO ACTION, so the database refuses the delete. Relying on it, instead of
 * counting loans first, keeps this correct even if a loan is added at the same moment.
 */
export async function deleteContact(
  db: Db,
  ownerUserId: string,
  id: string,
): Promise<DeleteContactResult> {
  try {
    const rows = await db
      .delete(contacts)
      .where(and(eq(contacts.id, id), eq(contacts.ownerUserId, ownerUserId)))
      .returning({ id: contacts.id });
    return rows.length > 0 ? "deleted" : "not_found";
  } catch (error) {
    // The WHERE clause already limits this to the caller's own contact, so a foreign key failure
    // can only mean "it exists and still has loans".
    if (dbErrorMatches(error, /FOREIGN KEY constraint failed/)) return "has_loans";
    throw error;
  }
}

/** The contact if `ownerUserId` owns it, otherwise null (it may not exist, or be someone else's). */
export async function findContact(
  db: Db,
  ownerUserId: string,
  id: string,
): Promise<ContactRow | null> {
  const [row] = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, id), eq(contacts.ownerUserId, ownerUserId)))
    .limit(1);
  return row ?? null;
}
