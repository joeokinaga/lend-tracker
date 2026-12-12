import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../app";
import { sessions, users } from "../db/schema";
import { testDb } from "../test/factories";
import { SESSION_TTL_SECONDS, sha256Hex } from "./session";

const NOW = new Date("2026-12-12T00:00:00Z");
const COOKIE = "__Host-session";
const app = createApp({ now: () => NOW });

// Builds the bindings a deployed Worker would see. Only what a test names is set, so "not set"
// really is not set (spreading `env` would also copy the test setup's own values).
const bindings = (extra: Record<string, string | undefined> = {}) =>
  ({ DB: env.DB, LINE_LOGIN_CHANNEL_ID: "test-login-channel", ...extra }) as unknown as Env;

const DEV_ON = { ENVIRONMENT: "development", AUTH_TEST_MODE: "1" };

const call = (path: string, init: RequestInit, b: Env) => app.request(path, init, b);

const testLogin = (body: unknown, b: Env) =>
  call(
    "/api/test/login",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    },
    b,
  );

const good = { lineUserId: "U-test-alice", displayName: "テストアリス" };

const tokenFrom = (res: Response) =>
  new RegExp(`${COOKIE}=([^;]+)`).exec(res.headers.get("set-cookie") ?? "")?.[1];

const userCount = async () => (await testDb().select().from(users)).length;
const sessionCount = async () => (await testDb().select().from(sessions)).length;

let logged: string[];
beforeEach(async () => {
  // Storage is isolated per test file, not per test: start every test from empty tables.
  await testDb().delete(users);
  logged = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
});

describe("the configuration the tests and `npm run dev` start from", () => {
  it("is marked development and does not enable the test login by itself", () => {
    expect(env.ENVIRONMENT).toBe("development");
    expect(env.AUTH_TEST_MODE).toBeUndefined();
  });
});

describe("POST /api/test/login is disabled unless AUTH_TEST_MODE=1 in development", () => {
  const disabledCases: [string, Record<string, string | undefined>][] = [
    ["AUTH_TEST_MODE is not set (development)", { ENVIRONMENT: "development" }],
    ["AUTH_TEST_MODE is not set (production)", { ENVIRONMENT: "production" }],
    ["AUTH_TEST_MODE is not set and ENVIRONMENT is missing", {}],
    ["AUTH_TEST_MODE=0 (development)", { ENVIRONMENT: "development", AUTH_TEST_MODE: "0" }],
    ["AUTH_TEST_MODE=true (development)", { ENVIRONMENT: "development", AUTH_TEST_MODE: "true" }],
  ];

  for (const [name, extra] of disabledCases) {
    it(`answers 404 like any unknown route when ${name}`, async () => {
      const res = await testLogin(good, bindings(extra));
      const unknown = await call("/api/does-not-exist", {}, bindings(extra));

      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(await unknown.json());
      expect(res.headers.get("set-cookie")).toBeNull();
      expect(await userCount()).toBe(0);
      expect(await sessionCount()).toBe(0);
    });
  }
});

describe("POST /api/test/login when enabled (AUTH_TEST_MODE=1, development)", () => {
  it("creates the user and a session with the same hardened cookie as the real login", async () => {
    const res = await testLogin(good, bindings(DEV_ON));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ displayName: "テストアリス", isFriend: false });

    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).toContain(`Max-Age=${SESSION_TTL_SECONDS}`);
    expect(cookie).not.toMatch(/Domain=/i);

    const [user] = await testDb().select().from(users);
    expect(user?.lineUserId).toBe("U-test-alice");
    const token = tokenFrom(res);
    expect(token).toBeDefined();
    const [session] = await testDb().select().from(sessions);
    expect(session?.id).toBe(await sha256Hex(token ?? ""));
  });

  it("gives a session that /api/me accepts, for each user separately", async () => {
    const a = await testLogin(good, bindings(DEV_ON));
    const b = await testLogin(
      { lineUserId: "U-test-bob", displayName: "テストボブ" },
      bindings(DEV_ON),
    );
    const me = async (res: Response) =>
      (
        await call(
          "/api/me",
          { headers: { Cookie: `${COOKIE}=${tokenFrom(res)}` } },
          bindings(DEV_ON),
        )
      ).json();
    expect(await me(a)).toEqual({ displayName: "テストアリス", isFriend: false });
    expect(await me(b)).toEqual({ displayName: "テストボブ", isFriend: false });
  });

  it("reuses the same user on a second login and updates the name", async () => {
    await testLogin(good, bindings(DEV_ON));
    const res = await testLogin({ ...good, displayName: "改名アリス" }, bindings(DEV_ON));
    expect(await res.json()).toMatchObject({ displayName: "改名アリス" });
    expect(await userCount()).toBe(1);
    expect(await sessionCount()).toBe(2);
  });

  describe("only U-test-* users with a valid name are accepted", () => {
    const longId = `U-test-${"a".repeat(41)}`;
    const bad: [string, unknown][] = [
      [
        "a real-looking LINE user ID",
        { lineUserId: `U${"0123456789abcdef".repeat(2)}`, displayName: "なりすまし" },
      ],
      ["an ID without the prefix", { lineUserId: "alice", displayName: "x" }],
      ["only the prefix", { lineUserId: "U-test-", displayName: "x" }],
      ["a prefix in another case", { lineUserId: "u-test-alice", displayName: "x" }],
      ["an ID with a space", { lineUserId: "U-test-a b", displayName: "x" }],
      ["an ID that is too long", { lineUserId: longId, displayName: "x" }],
      ["no ID", { displayName: "x" }],
      ["no name", { lineUserId: "U-test-alice" }],
      ["a blank name", { lineUserId: "U-test-alice", displayName: "   " }],
      ["a name over 50 characters", { lineUserId: "U-test-alice", displayName: "あ".repeat(51) }],
      ["a non-string name", { lineUserId: "U-test-alice", displayName: 1 }],
      ["a body that is not JSON", "not json"],
      ["a JSON null", "null"],
    ];

    for (const [name, body] of bad) {
      it(`rejects ${name} with 400 and creates nothing`, async () => {
        const res = await testLogin(body, bindings(DEV_ON));
        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ error: { code: "invalid_request" } });
        expect(res.headers.get("set-cookie")).toBeNull();
        expect(await userCount()).toBe(0);
        expect(await sessionCount()).toBe(0);
      });
    }

    it("accepts the longest ID and a 50-character name", async () => {
      const res = await testLogin(
        { lineUserId: `U-test-${"a".repeat(40)}`, displayName: "あ".repeat(50) },
        bindings(DEV_ON),
      );
      expect(res.status).toBe(200);
    });

    it("cannot be used to log in as an existing real user", async () => {
      const realId = `U${"0123456789abcdef".repeat(2)}`;
      await testDb().insert(users).values({ lineUserId: realId, displayName: "本物の利用者" });
      const res = await testLogin(
        { lineUserId: realId, displayName: "なりすまし" },
        bindings(DEV_ON),
      );
      expect(res.status).toBe(400);
      const [real] = await testDb().select().from(users);
      expect(real?.displayName).toBe("本物の利用者");
      expect(await sessionCount()).toBe(0);
    });
  });
});

describe("AUTH_TEST_MODE outside development stops the whole app", () => {
  const unsafe: [string, Record<string, string | undefined>][] = [
    ["production", { ENVIRONMENT: "production", AUTH_TEST_MODE: "1" }],
    ["production with AUTH_TEST_MODE=0", { ENVIRONMENT: "production", AUTH_TEST_MODE: "0" }],
    ["production with AUTH_TEST_MODE empty", { ENVIRONMENT: "production", AUTH_TEST_MODE: "" }],
    ["a config that forgot ENVIRONMENT", { AUTH_TEST_MODE: "1" }],
    ["an unknown environment", { ENVIRONMENT: "staging", AUTH_TEST_MODE: "1" }],
  ];

  for (const [name, extra] of unsafe) {
    it(`answers 500 on every route, and logs in nobody, in ${name}`, async () => {
      const b = bindings(extra);
      const responses = [
        await testLogin(good, b),
        await call("/api/health", {}, b),
        await call("/api/me", {}, b),
        await call("/api/does-not-exist", {}, b),
        await call("/api/auth/login", { method: "POST", body: "{}" }, b),
      ];
      for (const res of responses) {
        expect(res.status).toBe(500);
        expect(res.headers.get("set-cookie")).toBeNull();
        const text = await res.text();
        expect(text).toContain("server_error");
        // The reason is for the operator's log, not for whoever is calling.
        expect(text).not.toMatch(/AUTH_TEST_MODE|ENVIRONMENT|production|staging/);
      }
      expect(await userCount()).toBe(0);
      expect(await sessionCount()).toBe(0);
      // The log names the error type so the operator can find the cause, and nothing else.
      expect(logged.join("\n")).toContain("UnsafeTestModeError");
      expect(logged.join("\n")).not.toMatch(/production|staging/);
    });
  }

  it("recovers as soon as AUTH_TEST_MODE is removed", async () => {
    const res = await call("/api/health", {}, bindings({ ENVIRONMENT: "production" }));
    expect(res.status).toBe(200);
  });
});
