import { Hono } from "hono";
import { z } from "zod";
import { apiError } from "../http-error";
import type { AppEnv } from "./middleware";
import { startSession } from "./start-session";

// Real LINE user IDs are "U" + 32 hex characters and never contain a hyphen, so a `U-test-` ID
// can never be (or take over) a real user, even if this route were enabled by mistake.
const testLoginBody = z.object({
  lineUserId: z.string().regex(/^U-test-[A-Za-z0-9_-]{1,40}$/),
  displayName: z.string().trim().min(1).max(50),
});

export function testAuthRoutes() {
  const routes = new Hono<AppEnv>();

  routes.post("/api/test/login", async (c) => {
    // Disabled: indistinguishable from a route that does not exist.
    if (!c.get("testAuthEnabled")) return c.notFound();

    const body = testLoginBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) {
      return apiError(c, 400, "invalid_request", "ログイン情報が正しくありません。");
    }
    return startSession(c, body.data);
  });

  return routes;
}
