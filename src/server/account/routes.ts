import { Hono } from "hono";
import { type AppEnv, clearSessionCookie, requireAuth } from "../auth/middleware";
import { deleteAccount } from "./delete-account";

export function accountRoutes() {
  const routes = new Hono<AppEnv>();

  // Account deletion (退会). It cannot be undone, so the screen asks for confirmation (T18). The
  // API does not add a second step: the session cookie is SameSite=Lax, which keeps browsers from
  // sending it on cross-site DELETE requests. Only the logged-in user's own account is affected.
  routes.delete("/api/me", requireAuth, async (c) => {
    await deleteAccount(c.get("db"), c.get("user").id, c.get("now"));
    // The session rows went with the user; also tell the browser to drop the cookie.
    clearSessionCookie(c);
    return c.body(null, 204);
  });

  return routes;
}
