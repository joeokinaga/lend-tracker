import { eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { contacts, users } from "../db/schema";

/**
 * Deletes the user and everything that belongs to them (DESIGN.md §4 "退会").
 *
 * Deleting the `users` row cascades to the user's sessions, contacts (and their invites), loans,
 * notification deliveries addressed to them, and the notification items of those loans.
 *
 * Contacts of OTHER people that point at this user (the user was the borrower, linked by an
 * invite) must stay: they are the other person's records. But what identifies this user in them
 * has to go: the link itself, when they agreed to notifications and when they muted them. The
 * foreign key's ON DELETE SET NULL only clears `linked_user_id`, so the rest is cleared here.
 *
 * Both statements run in ONE D1 batch, which is a single transaction: if either fails, neither
 * has happened. The contacts are cleared first because they are found through `linked_user_id`,
 * which the user's deletion would null out.
 */
export async function deleteAccount(db: Db, userId: string, now: Date): Promise<void> {
  await db.batch([
    db
      .update(contacts)
      .set({
        linkedUserId: null,
        linkedAt: null,
        consentedAt: null,
        mutedAt: null,
        updatedAt: now.toISOString(),
      })
      .where(eq(contacts.linkedUserId, userId)),
    db.delete(users).where(eq(users.id, userId)),
  ]);
}
