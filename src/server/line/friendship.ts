import { and, eq, isNull, lte, or } from "drizzle-orm";
import type { Db } from "../db/client";
import { users } from "../db/schema";

/**
 * Records whether a user is a friend of the official account, as of `atMs` (UNIX milliseconds).
 *
 * LINE may deliver webhooks late and in a different order than they happened, and may deliver the
 * same one twice. So a state is applied only if it is at least as new as the one already stored
 * (`friend_changed_at`): an old "follow" arriving after a newer "unfollow" changes nothing, and
 * repeating an event gives the same result. On a tie the later arrival wins (the order of two
 * events in the same millisecond cannot be known).
 *
 * Returns true if a row was written; false if there is no such user (people who never logged in
 * are not in the table and are not created here) or the state is older than the stored one.
 */
export async function applyFriendState(
  db: Db,
  who: { lineUserId: string } | { userId: string },
  isFriend: boolean,
  atMs: number,
  now: Date,
): Promise<boolean> {
  const rows = await db
    .update(users)
    .set({ isFriend, friendChangedAt: atMs, updatedAt: now.toISOString() })
    .where(
      and(
        "lineUserId" in who ? eq(users.lineUserId, who.lineUserId) : eq(users.id, who.userId),
        or(isNull(users.friendChangedAt), lte(users.friendChangedAt, atMs)),
      ),
    )
    .returning({ id: users.id });
  return rows.length > 0;
}
