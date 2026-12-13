import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { INVITE_DAYS } from "../../shared/retention";
import { generateToken, sha256Hex } from "../auth/token";
import { findContact } from "../contacts/repository";
import type { Db } from "../db/client";
import { dbErrorMatches } from "../db/errors";
import { contacts, invites, users } from "../db/schema";

// Invitations (DESIGN.md §3, §5). The owner of a contact issues a link; whoever is logged in and
// opens it can agree to become that contact's counterpart. The link holds a random token; the
// database holds only its SHA-256, so the token exists in plain text only in the link itself.

export const INVITE_TTL_DAYS = INVITE_DAYS;
const INVITE_TTL_MS = INVITE_TTL_DAYS * 24 * 60 * 60 * 1000;

export type IssueResult =
  | { status: "issued"; token: string; expiresAt: string }
  | { status: "not_found" }
  | { status: "already_linked" };

/**
 * A new invitation for the owner's contact. The contact's earlier unused invitations stop working
 * (they expire now, so their links answer "expired" rather than "unknown"). One batch = one
 * transaction: there is never a moment with two valid invitations, or with none.
 */
export async function issueInvite(
  db: Db,
  ownerUserId: string,
  contactId: string,
  now: Date,
): Promise<IssueResult> {
  const contact = await findContact(db, ownerUserId, contactId);
  if (!contact) return { status: "not_found" };
  // Already someone's counterpart: an invitation could only ever be refused (409).
  if (contact.linkedUserId !== null) return { status: "already_linked" };

  const token = generateToken();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + INVITE_TTL_MS).toISOString();
  await db.batch([
    db
      .update(invites)
      .set({ expiresAt: nowIso })
      .where(
        and(
          eq(invites.contactId, contactId),
          isNull(invites.usedAt),
          gt(invites.expiresAt, nowIso),
        ),
      ),
    db.insert(invites).values({ contactId, tokenHash: await sha256Hex(token), expiresAt }),
  ]);
  return { status: "issued", token, expiresAt };
}

type InviteView = {
  inviteId: string;
  contactId: string;
  ownerUserId: string;
  contactLinkedUserId: string | null;
  inviterName: string;
  expiresAt: string;
  usedAt: string | null;
};

async function findByToken(db: Db, token: string): Promise<InviteView | null> {
  const [row] = await db
    .select({
      inviteId: invites.id,
      contactId: contacts.id,
      ownerUserId: contacts.ownerUserId,
      contactLinkedUserId: contacts.linkedUserId,
      inviterName: users.displayName,
      expiresAt: invites.expiresAt,
      usedAt: invites.usedAt,
    })
    .from(invites)
    .innerJoin(contacts, eq(contacts.id, invites.contactId))
    .innerJoin(users, eq(users.id, contacts.ownerUserId))
    .where(eq(invites.tokenHash, await sha256Hex(token)))
    .limit(1);
  return row ?? null;
}

const isUsable = (invite: InviteView, now: Date) =>
  invite.usedAt === null && invite.expiresAt > now.toISOString();

export type InspectResult =
  | { status: "ok"; inviterName: string; expiresAt: string; isOwnInvite: boolean }
  | { status: "not_found" }
  | { status: "gone" };

/** What the person who opened the link sees: who invited them, nothing about the contact. */
export async function inspectInvite(
  db: Db,
  viewerUserId: string,
  token: string,
  now: Date,
): Promise<InspectResult> {
  const invite = await findByToken(db, token);
  if (!invite) return { status: "not_found" };
  if (!isUsable(invite, now)) return { status: "gone" };
  return {
    status: "ok",
    inviterName: invite.inviterName,
    expiresAt: invite.expiresAt,
    isOwnInvite: invite.ownerUserId === viewerUserId,
  };
}

export type AcceptResult =
  | { status: "accepted"; inviterName: string }
  | { status: "not_found" }
  | { status: "gone" }
  | { status: "own_invite" }
  | { status: "contact_already_linked" }
  | { status: "already_linked_to_inviter" };

/**
 * Links the contact to `userId` and marks the invitation used. Returns true only if it did both.
 *
 * Both writes are ONE batch (one transaction) and each is guarded in SQL by the state of the
 * other, so even if two people accept the same link at the same moment, or the link was already
 * used, only a consistent state can result:
 * - the contact is linked only while this invitation is still unused and unexpired, and the
 *   contact is still unlinked;
 * - the invitation is marked used only if the contact is linked to this user.
 * A used link can therefore never link anything again, even after the contact is unlinked later.
 *
 * `acceptInvite` checks the same things first to give a precise reason; these guards are what
 * holds when the state changes between that check and this write. Exported so that they can be
 * tested on their own, without the checks in front of them.
 *
 * @throws if the user is already linked to another contact of the same owner (UNIQUE); nothing is
 *   written in that case.
 */
export async function linkContactWithInvite(
  db: Db,
  ref: { inviteId: string; contactId: string },
  userId: string,
  now: Date,
): Promise<boolean> {
  const nowIso = now.toISOString();
  const unusedInvite = sql`exists (
    select 1 from ${invites}
    where ${invites.id} = ${ref.inviteId} and ${invites.usedAt} is null and ${invites.expiresAt} > ${nowIso}
  )`;
  const linkedToMe = sql`exists (
    select 1 from ${contacts} where ${contacts.id} = ${ref.contactId} and ${contacts.linkedUserId} = ${userId}
  )`;

  const [linked] = await db.batch([
    db
      .update(contacts)
      .set({ linkedUserId: userId, linkedAt: nowIso, consentedAt: nowIso, updatedAt: nowIso })
      .where(and(eq(contacts.id, ref.contactId), isNull(contacts.linkedUserId), unusedInvite))
      .returning({ id: contacts.id }),
    db
      .update(invites)
      .set({ usedAt: nowIso })
      .where(
        and(
          eq(invites.id, ref.inviteId),
          isNull(invites.usedAt),
          gt(invites.expiresAt, nowIso),
          linkedToMe,
        ),
      ),
  ]);
  return linked.length > 0;
}

/** The accepting user becomes the contact's counterpart, and the invitation is used up. */
export async function acceptInvite(
  db: Db,
  userId: string,
  token: string,
  now: Date,
): Promise<AcceptResult> {
  const invite = await findByToken(db, token);
  if (!invite) return { status: "not_found" };
  if (!isUsable(invite, now)) return { status: "gone" };
  if (invite.ownerUserId === userId) return { status: "own_invite" };
  if (invite.contactLinkedUserId !== null) return { status: "contact_already_linked" };

  let linked: boolean;
  try {
    linked = await linkContactWithInvite(db, invite, userId, now);
  } catch (error) {
    // UNIQUE(owner_user_id, linked_user_id): this person is already the counterpart of another
    // contact of the same owner (the owner saved the same friend twice). Rolled back.
    if (
      dbErrorMatches(
        error,
        /UNIQUE constraint failed: contacts\.owner_user_id, contacts\.linked_user_id/,
      )
    ) {
      return { status: "already_linked_to_inviter" };
    }
    throw error;
  }
  if (linked) return { status: "accepted", inviterName: invite.inviterName };

  // Nothing was written: someone else got there first. Say why, from the state as it is now.
  const latest = await findByToken(db, token);
  if (!latest || !isUsable(latest, now)) return { status: "gone" };
  return { status: "contact_already_linked" };
}
