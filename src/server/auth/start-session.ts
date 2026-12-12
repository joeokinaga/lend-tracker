import type { Context } from "hono";
import { setCookie } from "hono/cookie";
import { users } from "../db/schema";
import type { VerifiedLineUser } from "./line-verify";
import { type AppEnv, SESSION_COOKIE, SESSION_COOKIE_PREFIX } from "./middleware";
import { createSession, SESSION_TTL_SECONDS } from "./session";

/**
 * Registers (or updates) the user, opens a session and sets the cookie.
 * The one place a session starts, shared by the LINE login and the test-only login.
 */
export async function startSession(c: Context<AppEnv>, identity: VerifiedLineUser) {
  const db = c.get("db");
  const now = c.get("now");

  const [user] = await db
    .insert(users)
    .values({ lineUserId: identity.lineUserId, displayName: identity.displayName })
    .onConflictDoUpdate({
      target: users.lineUserId,
      // is_friend is owned by the webhook / friendship API, so login must not reset it.
      set: { displayName: identity.displayName, updatedAt: now.toISOString() },
    })
    .returning();
  if (!user) throw new Error("failed to upsert user");

  const token = await createSession(db, user.id, now);
  setCookie(c, SESSION_COOKIE, token, {
    prefix: SESSION_COOKIE_PREFIX,
    path: "/",
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    maxAge: SESSION_TTL_SECONDS,
  });
  return c.json({ displayName: user.displayName, isFriend: user.isFriend });
}
