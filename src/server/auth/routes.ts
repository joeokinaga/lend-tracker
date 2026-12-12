import { Hono } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { users } from "../db/schema";
import { apiError } from "../http-error";
import { LineVerifyError, verifyLineIdToken } from "./line-verify";
import { type AppEnv, requireAuth, SESSION_COOKIE, SESSION_COOKIE_PREFIX } from "./middleware";
import { createSession, deleteSession, SESSION_TTL_SECONDS } from "./session";

const loginBody = z.object({ idToken: z.string().min(1).max(4096) });

type Deps = { fetch: typeof fetch };

export function authRoutes(deps: Deps) {
  const routes = new Hono<AppEnv>();

  routes.post("/api/auth/login", async (c) => {
    const channelId = c.env.LINE_LOGIN_CHANNEL_ID;
    if (!channelId) {
      // A deployment mistake, not the caller's fault. No value is logged.
      console.error("auth: LINE_LOGIN_CHANNEL_ID is not set");
      return apiError(c, 500, "server_error", "サーバーの設定に問題があります。");
    }

    const body = loginBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) {
      return apiError(c, 400, "invalid_request", "ログイン情報が正しくありません。");
    }

    const now = c.get("now");
    let verified: Awaited<ReturnType<typeof verifyLineIdToken>>;
    try {
      verified = await verifyLineIdToken(body.data.idToken, channelId, now, deps.fetch);
    } catch (error) {
      if (error instanceof LineVerifyError && error.kind === "invalid") {
        return apiError(
          c,
          401,
          "login_failed",
          "ログインできませんでした。もう一度お試しください。",
        );
      }
      // Log the kind only, never the token or anything LINE returned.
      console.error("auth: LINE verify unavailable");
      return apiError(
        c,
        502,
        "line_unavailable",
        "LINEとの通信に失敗しました。しばらくしてからもう一度お試しください。",
      );
    }

    const db = c.get("db");
    const [user] = await db
      .insert(users)
      .values({ lineUserId: verified.lineUserId, displayName: verified.displayName })
      .onConflictDoUpdate({
        target: users.lineUserId,
        // is_friend is owned by the webhook / friendship API, so login must not reset it.
        set: { displayName: verified.displayName, updatedAt: now.toISOString() },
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
  });

  routes.post("/api/auth/logout", requireAuth, async (c) => {
    await deleteSession(c.get("db"), c.get("sessionToken"));
    deleteCookie(c, SESSION_COOKIE, {
      prefix: SESSION_COOKIE_PREFIX,
      path: "/",
      secure: true,
    });
    return c.body(null, 204);
  });

  routes.get("/api/me", requireAuth, (c) => {
    const user = c.get("user");
    // Only what the screen needs. The internal ID and the LINE user ID stay on the server.
    return c.json({ displayName: user.displayName, isFriend: user.isFriend });
  });

  return routes;
}
