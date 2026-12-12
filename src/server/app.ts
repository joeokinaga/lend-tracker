import { Hono } from "hono";
import type { AppEnv } from "./auth/middleware";
import { authRoutes } from "./auth/routes";
import { createDb } from "./db/client";
import { apiError } from "./http-error";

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
    await next();
  });

  // API answers hold personal data (names, amounts), so no browser or proxy may keep a copy.
  app.use("/api/*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });

  app.get("/api/health", (c) => c.json({ status: "ok" }));
  app.route("/", authRoutes({ fetch: fetchFn }));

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
