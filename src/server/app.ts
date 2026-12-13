import { Hono } from "hono";
import { accountRoutes } from "./account/routes";
import type { AppEnv } from "./auth/middleware";
import { authRoutes } from "./auth/routes";
import { isTestAuthEnabled } from "./auth/test-mode";
import { testAuthRoutes } from "./auth/test-routes";
import { contactRoutes } from "./contacts/routes";
import { createDb } from "./db/client";
import { apiError } from "./http-error";
import { inviteRoutes } from "./invites/routes";
import { lineRoutes } from "./line/routes";
import { loanRoutes } from "./loans/routes";
import { sharedViewRoutes } from "./shared-view/routes";

type Deps = {
  /** Current time. Injected so tests can fix it (sessions expire, ID tokens expire). */
  now: () => Date;
  /** Used to call LINE. Tests replace it; the real one is never called from tests. */
  fetch: typeof fetch;
};

export function createApp(deps: Partial<Deps> = {}) {
  const now = deps.now ?? (() => new Date());
  const fetchFn = deps.fetch ?? fetch;

  const app = new Hono<AppEnv>();

  app.use("*", async (c, next) => {
    c.set("db", createDb(c.env.DB));
    c.set("now", now());
    // Throws (-> 500 for every route) if the test-only login is configured outside development.
    c.set("testAuthEnabled", isTestAuthEnabled(c.env));
    await next();
  });

  // Every answer: the browser must not guess another content type, and must not tell other sites
  // which address it came from (an invitation address carries a single-use token).
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
  });

  // API answers hold personal data (names, amounts), so no browser or proxy may keep a copy.
  app.use("/api/*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });

  app.get("/api/health", (c) => c.json({ status: "ok" }));
  app.route("/", authRoutes({ fetch: fetchFn }));
  app.route("/", testAuthRoutes());
  app.route("/", contactRoutes());
  app.route("/", loanRoutes());
  app.route("/", accountRoutes());
  app.route("/", inviteRoutes());
  app.route("/", sharedViewRoutes());
  app.route("/", lineRoutes());

  app.notFound((c) => apiError(c, 404, "not_found", "見つかりません"));

  // Unexpected errors: the cause is logged by name only, the client never sees it.
  app.onError((error, c) => {
    console.error(`unhandled error: ${error.name}`);
    return apiError(
      c,
      500,
      "server_error",
      "エラーが発生しました。しばらくしてからもう一度お試しください。",
    );
  });

  return app;
}

export const app = createApp();
