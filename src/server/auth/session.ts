import { and, eq, lte } from "drizzle-orm";
import { SESSION_DAYS } from "../../shared/retention";
import type { Db } from "../db/client";
import { sessions, users } from "../db/schema";
import { generateToken, sha256Hex } from "./token";

export { sha256Hex };

// DESIGN.md §5: the browser holds a random token; the DB holds only its SHA-256, so a leaked
// database cannot be used to log in. Deleting the row ends the session at once.

export const SESSION_TTL_SECONDS = SESSION_DAYS * 24 * 60 * 60;

/** Creates a session and returns the raw token (the only time it exists outside the cookie). */
export async function createSession(db: Db, userId: string, now: Date): Promise<string> {
  const token = generateToken();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000).toISOString();
  await db.insert(sessions).values({ id: await sha256Hex(token), userId, expiresAt });
  // Housekeeping: drop this user's expired sessions so the table does not grow without bound.
  await db
    .delete(sessions)
    .where(and(eq(sessions.userId, userId), lte(sessions.expiresAt, now.toISOString())));
  return token;
}

export type SessionUser = typeof users.$inferSelect;

/** The user for a raw session token, or null if it is unknown or expired. */
export async function findSessionUser(
  db: Db,
  token: string,
  now: Date,
): Promise<SessionUser | null> {
  const [row] = await db
    .select({ user: users, expiresAt: sessions.expiresAt })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.id, await sha256Hex(token)))
    .limit(1);
  // ISO-8601 UTC strings of the same shape sort the same way as the instants they name.
  if (!row || row.expiresAt <= now.toISOString()) return null;
  return row.user;
}

export async function deleteSession(db: Db, token: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, await sha256Hex(token)));
}
