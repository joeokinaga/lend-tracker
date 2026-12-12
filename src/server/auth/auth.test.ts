import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../app";
import { sessions, users } from "../db/schema";
import { testDb } from "../test/factories";
import { SESSION_TTL_SECONDS, sha256Hex } from "./session";

const CHANNEL = "test-login-channel";
const NOW = new Date("2026-12-12T00:00:00Z");
const COOKIE = "__Host-session";

let clock = NOW;
const advance = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};

type LineAnswer = { status?: number; body?: Record<string, unknown> } | "network-error";
let lineAnswer: LineAnswer;
let lineCalls: { body: URLSearchParams }[];

const idTokenPayload = (overrides: Record<string, unknown> = {}) => ({
  sub: "U-fake-1",
  aud: CHANNEL,
  exp: NOW.getTime() / 1000 + 3600,
  name: "テスト太郎",
  ...overrides,
});

const fakeLine = vi.fn<typeof fetch>(async (_url, init) => {
  lineCalls.push({ body: new URLSearchParams(String(init?.body)) });
  if (lineAnswer === "network-error") throw new TypeError("network down");
  return new Response(JSON.stringify(lineAnswer.body ?? idTokenPayload()), {
    status: lineAnswer.status ?? 200,
  });
});

const app = createApp({ now: () => clock, fetch: fakeLine });

const post = (path: string, body?: unknown, cookie?: string, bindings: Env = env) =>
  app.request(
    path,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(cookie ? { Cookie: `${COOKIE}=${cookie}` } : {}),
      },
      ...(body === undefined
        ? {}
        : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    },
    bindings,
  );

const get = (path: string, cookie?: string) =>
  app.request(path, cookie ? { headers: { Cookie: `${COOKIE}=${cookie}` } } : {}, env);

const tokenFrom = (res: Response) => {
  const match = new RegExp(`${COOKIE}=([^;]+)`).exec(res.headers.get("set-cookie") ?? "");
  return match?.[1];
};

const login = async (overrides: Record<string, unknown> = {}) => {
  lineAnswer = { body: idTokenPayload(overrides) };
  const res = await post("/api/auth/login", { idToken: "good-token" });
  expect(res.status).toBe(200);
  const token = tokenFrom(res);
  if (!token) throw new Error("no session cookie");
  return token;
};

let logged: string[];
beforeEach(async () => {
  // Storage is isolated per test file, not per test: start every test from empty tables.
  // Sessions go with their users (ON DELETE CASCADE).
  await testDb().delete(users);
  clock = NOW;
  lineAnswer = { body: idTokenPayload() };
  lineCalls = [];
  fakeLine.mockClear();
  logged = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/auth/login", () => {
  it("creates the user and a session, and sets a hardened cookie", async () => {
    const res = await post("/api/auth/login", { idToken: "good-token" });
    expect(res.status).toBe(200);
    // Nothing internal (user ID, LINE user ID) goes back to the browser.
    expect(await res.json()).toEqual({ displayName: "テスト太郎", isFriend: false });

    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(new RegExp(`^${COOKIE}=`));
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).toContain(`Max-Age=${SESSION_TTL_SECONDS}`);
    expect(cookie).not.toMatch(/Domain=/i);

    const [user] = await testDb().select().from(users);
    expect(user?.lineUserId).toBe("U-fake-1");
  });

  it("asks LINE to check the ID token against our own channel ID", async () => {
    await post("/api/auth/login", { idToken: "good-token" });
    expect(lineCalls).toHaveLength(1);
    expect(lineCalls[0]?.body.get("client_id")).toBe(CHANNEL);
    expect(lineCalls[0]?.body.get("id_token")).toBe("good-token");
  });

  it("stores only the SHA-256 of the session token, 30 days ahead", async () => {
    const token = await login();
    const rows = await testDb().select().from(sessions);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(await sha256Hex(token));
    expect(rows[0]?.id).not.toBe(token);
    expect(rows[0]?.expiresAt).toBe(
      new Date(NOW.getTime() + SESSION_TTL_SECONDS * 1000).toISOString(),
    );
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 bytes, base64url
  });

  it("gives every login a different token", async () => {
    const first = await login();
    const second = await login();
    expect(first).not.toBe(second);
  });

  it("updates the name on a later login but keeps the same user and is_friend", async () => {
    await login();
    await testDb().update(users).set({ isFriend: true });
    lineAnswer = { body: idTokenPayload({ name: "改名した太郎" }) };
    const res = await post("/api/auth/login", { idToken: "good-token" });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ displayName: "改名した太郎", isFriend: true });
    expect(await testDb().select().from(users)).toHaveLength(1);
  });

  it("deletes this user's expired sessions when they log in again", async () => {
    await login();
    advance((SESSION_TTL_SECONDS + 1) * 1000);
    lineAnswer = { body: idTokenPayload({ exp: clock.getTime() / 1000 + 3600 }) };
    await post("/api/auth/login", { idToken: "good-token" });
    expect(await testDb().select().from(sessions)).toHaveLength(1);
  });

  describe("failures never create a user, a session or a cookie", () => {
    const expectRejected = async (res: Response, status: number, code: string) => {
      expect(res.status).toBe(status);
      expect(res.headers.get("set-cookie")).toBeNull();
      expect(await res.json()).toMatchObject({ error: { code } });
      expect(await testDb().select().from(users)).toHaveLength(0);
      expect(await testDb().select().from(sessions)).toHaveLength(0);
    };

    it("LINE rejects the token", async () => {
      lineAnswer = { status: 400, body: { error_description: "Invalid IdToken." } };
      await expectRejected(await post("/api/auth/login", { idToken: "bad" }), 401, "login_failed");
    });

    it("aud is another channel's", async () => {
      lineAnswer = { body: idTokenPayload({ aud: "another-channel" }) };
      await expectRejected(await post("/api/auth/login", { idToken: "t" }), 401, "login_failed");
    });

    it("the ID token has expired", async () => {
      lineAnswer = { body: idTokenPayload({ exp: NOW.getTime() / 1000 - 1 }) };
      await expectRejected(await post("/api/auth/login", { idToken: "t" }), 401, "login_failed");
    });

    it("LINE cannot be reached", async () => {
      lineAnswer = "network-error";
      await expectRejected(
        await post("/api/auth/login", { idToken: "t" }),
        502,
        "line_unavailable",
      );
    });

    it("LINE answers 5xx", async () => {
      lineAnswer = { status: 503, body: {} };
      await expectRejected(
        await post("/api/auth/login", { idToken: "t" }),
        502,
        "line_unavailable",
      );
    });

    it("the body is not valid", async () => {
      for (const body of [
        {},
        { idToken: "" },
        { idToken: 123 },
        { idToken: "x".repeat(4097) },
        "not json",
        "null",
      ]) {
        await expectRejected(await post("/api/auth/login", body), 400, "invalid_request");
      }
      expect(lineCalls).toHaveLength(0); // LINE is not even asked
    });

    it("the channel ID is not configured", async () => {
      const bindings = { DB: env.DB } as Env;
      await expectRejected(
        await post("/api/auth/login", { idToken: "t" }, undefined, bindings),
        500,
        "server_error",
      );
    });
  });
});

describe("GET /api/me", () => {
  it("is 401 without a cookie", async () => {
    const res = await get("/api/me");
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: "unauthorized" } });
  });

  it("returns only the logged-in user's name and friend state", async () => {
    const token = await login();
    const res = await get("/api/me", token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ displayName: "テスト太郎", isFriend: false });
  });

  it("returns each user's own data when two users are logged in", async () => {
    const a = await login({ sub: "U-fake-a", name: "Aさん" });
    const b = await login({ sub: "U-fake-b", name: "Bさん" });
    expect(await (await get("/api/me", a)).json()).toMatchObject({ displayName: "Aさん" });
    expect(await (await get("/api/me", b)).json()).toMatchObject({ displayName: "Bさん" });
  });

  it("is 401 for an unknown, tampered or empty token", async () => {
    const token = await login();
    for (const bad of ["unknown", `${token}x`, token.slice(1), "", await sha256Hex(token)]) {
      expect((await get("/api/me", bad)).status).toBe(401);
    }
  });

  describe("session expiry boundary (30 days)", () => {
    it("still works one millisecond before the expiry", async () => {
      const token = await login();
      advance(SESSION_TTL_SECONDS * 1000 - 1);
      expect((await get("/api/me", token)).status).toBe(200);
    });

    it("is 401 exactly at the expiry", async () => {
      const token = await login();
      advance(SESSION_TTL_SECONDS * 1000);
      expect((await get("/api/me", token)).status).toBe(401);
    });
  });

  it("is 401 once the user's row is gone (e.g. after account deletion)", async () => {
    const token = await login();
    await testDb().delete(users);
    expect((await get("/api/me", token)).status).toBe(401);
  });
});

describe("POST /api/auth/logout", () => {
  it("is 401 without a session", async () => {
    expect((await post("/api/auth/logout")).status).toBe(401);
  });

  it("deletes the session, clears the cookie and makes the token useless", async () => {
    const token = await login();
    const res = await post("/api/auth/logout", undefined, token);
    expect(res.status).toBe(204);
    expect(res.headers.get("set-cookie") ?? "").toMatch(/Max-Age=0/);
    expect(await testDb().select().from(sessions)).toHaveLength(0);
    expect((await get("/api/me", token)).status).toBe(401);
  });

  it("only ends the caller's own session", async () => {
    const a = await login({ sub: "U-fake-a", name: "Aさん" });
    const b = await login({ sub: "U-fake-b", name: "Bさん" });
    await post("/api/auth/logout", undefined, a);
    expect((await get("/api/me", a)).status).toBe(401);
    expect((await get("/api/me", b)).status).toBe(200);
  });
});

describe("API responses", () => {
  it("are marked no-store, including errors", async () => {
    const token = await login();
    for (const res of [
      await get("/api/me", token),
      await get("/api/me"),
      await get("/api/health"),
    ]) {
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("answer an unexpected failure with a fixed message and no internal details", async () => {
    // Break the DB on purpose: the user lookup throws an error that mentions table names.
    const broken = {
      DB: {
        prepare: () => {
          throw new Error("D1 exploded: table sessions");
        },
      },
    } as unknown as Env;
    const res = await app.request("/api/me", { headers: { Cookie: `${COOKIE}=whatever` } }, broken);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).toContain("server_error");
    expect(text).not.toMatch(/D1|sessions|exploded/);
  });
});

describe("logs", () => {
  it("never contain the LINE user ID, the display name or any token", async () => {
    // A success, then every kind of failure, then a normal session use and logout.
    const token = await login({ sub: "U-secret-sub", name: "秘密の太郎" });
    await get("/api/me", token);
    await post("/api/auth/logout", undefined, token);

    lineAnswer = {
      status: 400,
      body: { error_description: "Invalid IdToken.", sub: "U-secret-sub" },
    };
    await post("/api/auth/login", { idToken: "secret-id-token" });
    lineAnswer = "network-error";
    await post("/api/auth/login", { idToken: "secret-id-token" });
    await post("/api/auth/login", { idToken: "t" }, undefined, { DB: env.DB } as Env);

    const output = logged.join("\n");
    for (const secret of ["U-secret-sub", "秘密の太郎", "secret-id-token", token]) {
      expect(output).not.toContain(secret);
    }
  });
});
