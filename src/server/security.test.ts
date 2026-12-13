import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createApp } from "./app";

// Release checks (docs/RELEASE.md): properties of the whole app, not of one feature.

const app = createApp();

/** Every route the app registers, one entry per method and path. Middleware (`ALL`) is skipped. */
function registeredRoutes() {
  const seen = new Set<string>();
  const routes: { method: string; path: string }[] = [];
  for (const route of app.routes) {
    if (route.method === "ALL") continue;
    const key = `${route.method} ${route.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    routes.push({ method: route.method, path: route.path });
  }
  return routes;
}

// The ONLY routes that answer without a login. Anything new has to be added here on purpose.
const OPEN_ROUTES = new Set([
  "GET /api/health",
  "POST /api/auth/login", // checks an ID token
  "POST /api/test/login", // 404 unless the development-only switch is on
  "POST /webhook/line", // checks LINE's signature
]);

const asRequest = (path: string) => path.replace(/:[A-Za-z]+/g, "x");

describe("every API route needs a login, except a short list", () => {
  const routes = registeredRoutes();

  it("finds the routes (so that this test cannot pass by checking nothing)", () => {
    expect(routes.length).toBeGreaterThan(25);
    for (const open of OPEN_ROUTES) {
      expect(
        routes.map((r) => `${r.method} ${r.path}`),
        open,
      ).toContain(open);
    }
  });

  it.each(
    routes
      .filter((r) => !OPEN_ROUTES.has(`${r.method} ${r.path}`))
      .map((r) => [`${r.method} ${r.path}`, r]),
  )("%s answers 401 without a session", async (_name, route) => {
    const response = await app.request(
      asRequest(route.path),
      {
        method: route.method,
        headers: { "Content-Type": "application/json" },
        body: route.method === "GET" ? null : "{}",
      },
      env,
    );
    expect(response.status).toBe(401);
    expect(await response.text()).not.toMatch(/user|loan|contact|SELECT|sqlite/i);
  });

  it("answers 401 for a session token that does not exist, too", async () => {
    const response = await app.request(
      "/api/loans",
      { headers: { Cookie: "__Host-session=not-a-real-token" } },
      env,
    );
    expect(response.status).toBe(401);
  });

  it("the open routes do not hand out data without credentials", async () => {
    const login = await app.request(
      "/api/auth/login",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
      env,
    );
    expect(login.status).toBeGreaterThanOrEqual(400);
    const testLogin = await app.request(
      "/api/test/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lineUserId: "U-test-1", displayName: "x" }),
      },
      env,
    );
    expect(testLogin.status).toBe(404); // not enabled in this environment
    expect(testLogin.headers.get("set-cookie")).toBeNull();
    const webhook = await app.request("/webhook/line", { method: "POST", body: "{}" }, env);
    expect(webhook.status).toBeGreaterThanOrEqual(400);
  });
});

describe("what every answer says to the browser", () => {
  it.each(["/api/health", "/api/nothing-here", "/api/loans"])(
    "%s: no sniffing, no referrer, and API answers are not cached",
    async (path) => {
      const response = await app.request(path, {}, env);
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(response.headers.get("cache-control")).toBe("no-store");
    },
  );

  it("the webhook answer carries them too", async () => {
    const response = await app.request("/webhook/line", { method: "POST", body: "{}" }, env);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });
});

describe("an unexpected failure tells the client nothing about the inside", () => {
  it("answers a fixed 500 and keeps the cause out of the body and the log text", async () => {
    const broken = new Proxy(env.DB, {
      get: () => () => {
        throw new Error("SECRET-DETAIL select * from users U-test-9");
      },
    });
    const logged: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => logged.push(args.map(String).join(" "));
    try {
      const response = await app.request(
        "/api/loans",
        { headers: { Cookie: "__Host-session=abc" } },
        { ...env, DB: broken },
      );
      expect(response.status).toBe(500);
      const body = await response.text();
      expect(JSON.parse(body)).toEqual({
        error: {
          code: "server_error",
          message: "エラーが発生しました。しばらくしてからもう一度お試しください。",
        },
      });
      expect(body).not.toMatch(/SECRET|select|U-test/i);
      expect(logged.join("\n")).not.toMatch(/SECRET|select|U-test/i);
    } finally {
      console.error = original;
    }
  });
});
