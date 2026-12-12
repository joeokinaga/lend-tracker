import type { Context } from "hono";
import { deleteCookie, getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { Db } from "../db/client";
import { unauthorized } from "../http-error";
import { findSessionUser, type SessionUser } from "./session";

// `__Host-` makes browsers require Secure + Path=/ and refuse a Domain, so a sibling subdomain
// cannot plant or overwrite the cookie.
export const SESSION_COOKIE = "session";
export const SESSION_COOKIE_PREFIX = "host" as const;

export type AppEnv = {
  Bindings: Env;
  Variables: {
    db: Db;
    now: Date;
    /** Whether POST /api/test/login is on. Computed per request by `isTestAuthEnabled`. */
    testAuthEnabled: boolean;
    user: SessionUser;
    sessionToken: string;
  };
};

/** Tells the browser to drop the session cookie (logout, account deletion). */
export function clearSessionCookie(c: Context<AppEnv>) {
  deleteCookie(c, SESSION_COOKIE, { prefix: SESSION_COOKIE_PREFIX, path: "/", secure: true });
}

/** Every route behind this sees only a valid, unexpired session; anything else is a 401. */
export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE, SESSION_COOKIE_PREFIX);
  if (!token) return unauthorized(c);
  const user = await findSessionUser(c.get("db"), token, c.get("now"));
  if (!user) return unauthorized(c);
  c.set("user", user);
  c.set("sessionToken", token);
  await next();
});
