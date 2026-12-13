import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../app";
import { createSession } from "../auth/session";
import { users } from "../db/schema";
import { createUser, testDb } from "../test/factories";

// 2026-12-12 09:00 JST.
const NOW = new Date("2026-12-12T00:00:00Z");
const T = NOW.getTime();
let clock = NOW;
const app = createApp({ now: () => clock });

const SECRET = "test-channel-secret";
const COOKIE = "__Host-session";

async function sign(body: Uint8Array, secret = SECRET): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", key, body))));
}

type Options = { signature?: string | null; secret?: string; bindings?: Env; method?: string };

/** POSTs the body to the webhook, signed with the test secret unless told otherwise. */
async function webhook(body: unknown, options: Options = {}) {
  const raw = new TextEncoder().encode(typeof body === "string" ? body : JSON.stringify(body));
  const signature =
    options.signature === undefined ? await sign(raw, options.secret) : options.signature;
  return app.request(
    "/webhook/line",
    {
      method: options.method ?? "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        ...(signature === null ? {} : { "X-Line-Signature": signature }),
      },
      body: raw,
    },
    options.bindings ?? env,
  );
}

const payload = (...events: unknown[]) => ({
  destination: "U0000000000000000000000000000000",
  events,
});
const follow = (userId: string, timestamp = T, extra: Record<string, unknown> = {}) => ({
  type: "follow",
  mode: "active",
  timestamp,
  source: { type: "user", userId },
  webhookEventId: "01H",
  deliveryContext: { isRedelivery: false },
  replyToken: "x",
  ...extra,
});
const unfollow = (userId: string, timestamp = T, extra: Record<string, unknown> = {}) => ({
  type: "unfollow",
  mode: "active",
  timestamp,
  source: { type: "user", userId },
  webhookEventId: "01H",
  deliveryContext: { isRedelivery: false },
  ...extra,
});

const dbUser = async (id: string) =>
  (await testDb().select().from(users).where(eq(users.id, id)))[0];
const allUsers = () => testDb().select().from(users);

let logged: string[];
beforeEach(async () => {
  // Storage is isolated per test file, not per test: start every test from empty tables.
  await testDb().delete(users);
  clock = NOW;
  logged = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
});

describe("POST /webhook/line: the signature", () => {
  it("is 401 without a signature, and does not touch any data", async () => {
    const user = await createUser({ lineUserId: "U-test-a" });
    const before = await allUsers();
    const res = await webhook(payload(follow("U-test-a")), { signature: null });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: "invalid_signature" } });
    expect(await allUsers()).toEqual(before);
    expect((await dbUser(user.id))?.isFriend).toBe(false);
  });

  it("is 401 for a wrong, malformed or empty signature", async () => {
    const user = await createUser({ lineUserId: "U-test-a" });
    const body = payload(follow("U-test-a"));
    const good = await sign(new TextEncoder().encode(JSON.stringify(body)));
    for (const signature of [
      "",
      "invalid",
      "A".repeat(44),
      good.slice(1),
      `${good}A`,
      await sign(new TextEncoder().encode("{}")),
    ]) {
      expect((await webhook(body, { signature })).status, signature).toBe(401);
    }
    expect((await dbUser(user.id))?.isFriend).toBe(false);
  });

  it("is 401 when signed with another secret", async () => {
    await createUser({ lineUserId: "U-test-a" });
    const res = await webhook(payload(follow("U-test-a")), { secret: "another-secret" });
    expect(res.status).toBe(401);
  });

  it("is 401 when the body was changed after signing, even by one character", async () => {
    const user = await createUser({ lineUserId: "U-test-a" });
    const raw = JSON.stringify(payload(follow("U-test-a")));
    const signature = await sign(new TextEncoder().encode(raw));
    const res = await webhook(raw.replace("follow", "follox"), { signature });
    expect(res.status).toBe(401);
    expect((await dbUser(user.id))?.isFriend).toBe(false);
  });

  it("is 401 even when the body is not JSON, and checks the signature first", async () => {
    const res = await webhook("not json at all", { signature: "invalid" });
    expect(res.status).toBe(401);
  });

  it("works on the exact bytes: spacing, key order and Japanese text are left as sent", async () => {
    const user = await createUser({ lineUserId: "U-test-a" });
    // Hand-written, with odd whitespace, reordered keys and non-ASCII text that no JSON.stringify
    // would reproduce. The signature covers these bytes, so this must be accepted as is.
    const raw = `{\n  "events" : [ {"timestamp":${T},"source":{"userId":"U-test-a","type":"user"},"type":"follow","text":"こんにちは　世界"} ] ,\n"destination":"U0"}\n`;
    const res = await webhook(raw);
    expect(res.status).toBe(200);
    expect((await dbUser(user.id))?.isFriend).toBe(true);
  });

  it("does not accept the signature of another request (the body is part of it)", async () => {
    const user = await createUser({ lineUserId: "U-test-a" });
    const signatureOfEmpty = await sign(new TextEncoder().encode(JSON.stringify(payload())));
    const res = await webhook(payload(follow("U-test-a")), { signature: signatureOfEmpty });
    expect(res.status).toBe(401);
    expect((await dbUser(user.id))?.isFriend).toBe(false);
  });

  it("does not need a login cookie, and ignores one", async () => {
    const user = await createUser({ lineUserId: "U-test-a" });
    const other = await createUser({ lineUserId: "U-test-b" });
    const token = await createSession(testDb(), other.id, NOW);
    const raw = new TextEncoder().encode(JSON.stringify(payload(follow("U-test-a"))));
    const res = await app.request(
      "/webhook/line",
      {
        method: "POST",
        headers: { "X-Line-Signature": await sign(raw), Cookie: `${COOKIE}=${token}` },
        body: raw,
      },
      env,
    );
    expect(res.status).toBe(200);
    expect((await dbUser(user.id))?.isFriend).toBe(true);
    expect((await dbUser(other.id))?.isFriend).toBe(false);
  });

  it("is 500 when the channel secret is not configured (missing or empty), and accepts nothing", async () => {
    const user = await createUser({ lineUserId: "U-test-a" });
    for (const bindings of [
      { DB: env.DB },
      { DB: env.DB, LINE_CHANNEL_SECRET: "" },
    ] as unknown as Env[]) {
      // signed correctly with the secret the sender would use: still refused, there is nothing to check against
      const res = await webhook(payload(follow("U-test-a")), { bindings });
      expect(res.status).toBe(500);
      expect(await res.json()).toMatchObject({ error: { code: "server_error" } });
    }
    expect((await dbUser(user.id))?.isFriend).toBe(false);
  });

  it("is 413 for a body over 1 MB, without trusting it", async () => {
    const huge = "x".repeat(1_000_001);
    const res = await webhook(huge, { signature: await sign(new TextEncoder().encode(huge)) });
    expect(res.status).toBe(413);
  });

  it("only accepts POST", async () => {
    for (const method of ["GET", "PUT", "DELETE"]) {
      const res = await app.request("/webhook/line", { method }, env);
      expect([404, 405]).toContain(res.status);
    }
  });
});

describe("POST /webhook/line: verified requests", () => {
  it("answers 200 with no events (the console's Verify button)", async () => {
    const res = await webhook(payload());
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
  });

  it("follow sets is_friend, unfollow clears it, and the time of the event is recorded", async () => {
    const user = await createUser({ lineUserId: "U-test-a" });
    await webhook(payload(follow("U-test-a", T)));
    expect(await dbUser(user.id)).toMatchObject({
      isFriend: true,
      friendChangedAt: T,
      updatedAt: NOW.toISOString(),
    });
    await webhook(payload(unfollow("U-test-a", T + 1000)));
    expect(await dbUser(user.id)).toMatchObject({ isFriend: false, friendChangedAt: T + 1000 });
  });

  it("treats an unblock (a follow with isUnblocked) as a follow", async () => {
    const user = await createUser({ lineUserId: "U-test-a", isFriend: false });
    await webhook(payload(follow("U-test-a", T, { follow: { isUnblocked: true } })));
    expect((await dbUser(user.id))?.isFriend).toBe(true);
  });

  it("only changes the person named in the event", async () => {
    const a = await createUser({ lineUserId: "U-test-a" });
    const b = await createUser({ lineUserId: "U-test-b", isFriend: true });
    const c = await createUser({ lineUserId: "U-test-c" });
    await webhook(payload(follow("U-test-a"), unfollow("U-test-b")));
    expect((await dbUser(a.id))?.isFriend).toBe(true);
    expect((await dbUser(b.id))?.isFriend).toBe(false);
    expect(await dbUser(c.id)).toMatchObject({ isFriend: false, friendChangedAt: null });
  });

  it("ignores people who have never logged in, and does not create them", async () => {
    const known = await createUser({ lineUserId: "U-test-known" });
    const before = await allUsers();
    const res = await webhook(payload(follow("U-test-stranger"), follow("U-test-known")));
    expect(res.status).toBe(200);
    const after = await allUsers();
    expect(after).toHaveLength(before.length);
    expect(after.map((u) => u.lineUserId)).not.toContain("U-test-stranger");
    expect((await dbUser(known.id))?.isFriend).toBe(true); // the rest of the request still ran
  });

  it("ignores events that are not a person following or unfollowing", async () => {
    const user = await createUser({ lineUserId: "U-test-a", isFriend: true });
    const before = await allUsers();
    const res = await webhook(
      payload(
        {
          type: "message",
          timestamp: T,
          source: { type: "user", userId: "U-test-a" },
          message: { type: "text", text: "unfollow" },
        },
        {
          type: "unfollow",
          timestamp: T,
          source: { type: "group", groupId: "G1", userId: "U-test-a" },
        },
        { type: "unfollow", timestamp: T, source: { type: "room", roomId: "R1" } },
        { type: "unfollow", timestamp: T },
        { type: "unfollow", timestamp: T, source: { type: "user" } },
        { type: "unfollow", timestamp: T, source: { type: "user", userId: "" } },
        { type: "unfollow", source: { type: "user", userId: "U-test-a" } },
        { type: "unfollow", timestamp: "now", source: { type: "user", userId: "U-test-a" } },
        { type: "unfollow", timestamp: -1, source: { type: "user", userId: "U-test-a" } },
        { type: "unfollow", timestamp: 1.5, source: { type: "user", userId: "U-test-a" } },
        {
          type: "unfollow",
          mode: "standby",
          timestamp: T,
          source: { type: "user", userId: "U-test-a" },
        },
        {
          type: "unfollow",
          mode: "something-new",
          timestamp: T,
          source: { type: "user", userId: "U-test-a" },
        },
        null,
        "unfollow",
        42,
        [],
      ),
    );
    expect(res.status).toBe(200);
    expect(await allUsers()).toEqual(before);
    expect((await dbUser(user.id))?.isFriend).toBe(true);
  });

  it("handles a good event next to bad ones in the same request", async () => {
    const user = await createUser({ lineUserId: "U-test-a" });
    await webhook(payload({ type: "unfollow" }, null, follow("U-test-a"), "x"));
    expect((await dbUser(user.id))?.isFriend).toBe(true);
  });

  it("is 400 for a signed body that is not the shape LINE sends", async () => {
    for (const body of [
      "not json",
      "null",
      "[]",
      '"events"',
      "{}",
      '{"events":"x"}',
      '{"events":{}}',
    ]) {
      const res = await webhook(body);
      expect(res.status, body).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: "invalid_request" } });
    }
  });

  describe("late, repeated and out-of-order events", () => {
    it("gives the same result when the same event is delivered again (redelivery)", async () => {
      const user = await createUser({ lineUserId: "U-test-a" });
      const event = follow("U-test-a", T);
      await webhook(payload(event));
      const first = await dbUser(user.id);
      for (let i = 0; i < 3; i++) {
        const again = await webhook(payload({ ...event, deliveryContext: { isRedelivery: true } }));
        expect(again.status).toBe(200);
      }
      const after = await dbUser(user.id);
      expect(after).toMatchObject({ isFriend: true, friendChangedAt: T });
      expect({ ...after, updatedAt: "" }).toEqual({ ...first, updatedAt: "" });
    });

    it("does not let an older follow undo a newer unfollow (arrives late)", async () => {
      const user = await createUser({ lineUserId: "U-test-a" });
      await webhook(payload(follow("U-test-a", T)));
      await webhook(payload(unfollow("U-test-a", T + 5000)));
      await webhook(payload(follow("U-test-a", T))); // the old follow, delivered again
      expect(await dbUser(user.id)).toMatchObject({ isFriend: false, friendChangedAt: T + 5000 });
    });

    it("does not let an older unfollow undo a newer follow", async () => {
      const user = await createUser({ lineUserId: "U-test-a" });
      await webhook(payload(follow("U-test-a", T + 5000)));
      await webhook(payload(unfollow("U-test-a", T)));
      expect(await dbUser(user.id)).toMatchObject({ isFriend: true, friendChangedAt: T + 5000 });
    });

    it("ends in the newest state when one request lists the events newest first", async () => {
      const user = await createUser({ lineUserId: "U-test-a" });
      await webhook(
        payload(
          unfollow("U-test-a", T + 3000),
          follow("U-test-a", T + 1000),
          unfollow("U-test-a", T + 2000),
        ),
      );
      expect(await dbUser(user.id)).toMatchObject({ isFriend: false, friendChangedAt: T + 3000 });
    });

    it("applies a newer event after an older one (block, unblock, block again)", async () => {
      const user = await createUser({ lineUserId: "U-test-a" });
      await webhook(
        payload(follow("U-test-a", T), unfollow("U-test-a", T + 1), follow("U-test-a", T + 2)),
      );
      expect((await dbUser(user.id))?.isFriend).toBe(true);
      await webhook(payload(unfollow("U-test-a", T + 3)));
      expect((await dbUser(user.id))?.isFriend).toBe(false);
    });

    it("lets the later arrival win when two events have the same millisecond", async () => {
      const user = await createUser({ lineUserId: "U-test-a" });
      await webhook(payload(follow("U-test-a", T)));
      await webhook(payload(unfollow("U-test-a", T)));
      expect((await dbUser(user.id))?.isFriend).toBe(false);
    });

    it("takes the event's own time, not the time it arrived", async () => {
      const user = await createUser({ lineUserId: "U-test-a" });
      clock = new Date(T + 60_000);
      await webhook(payload(follow("U-test-a", T - 120_000)));
      expect((await dbUser(user.id))?.friendChangedAt).toBe(T - 120_000);
    });
  });

  it("never logs LINE user IDs or event data", async () => {
    await createUser({ lineUserId: "U-test-secret-id" });
    await webhook(payload(follow("U-test-secret-id"), follow("U-test-stranger-id")));
    await webhook(payload(follow("U-test-secret-id")), { signature: "invalid" });
    await webhook("not json");
    await webhook(payload(follow("U-test-secret-id")), { bindings: { DB: env.DB } as Env });
    const output = logged.join("\n");
    for (const secret of ["U-test-", "secret-id", "stranger-id", SECRET]) {
      expect(output).not.toContain(secret);
    }
  });
});

describe("PATCH /api/me/friendship", () => {
  async function loggedIn(overrides: Partial<typeof users.$inferInsert> = {}) {
    const user = await createUser(overrides);
    const token = await createSession(testDb(), user.id, NOW);
    return { id: user.id, cookie: `${COOKIE}=${token}` };
  }
  const patch = (who: { cookie: string } | undefined, body: unknown) =>
    app.request(
      "/api/me/friendship",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...(who ? { Cookie: who.cookie } : {}) },
        body: typeof body === "string" ? body : JSON.stringify(body),
      },
      env,
    );

  it("is 401 without a login, and changes nothing", async () => {
    const user = await createUser({ lineUserId: "U-test-a" });
    expect((await patch(undefined, { isFriend: true })).status).toBe(401);
    expect((await dbUser(user.id))?.isFriend).toBe(false);
  });

  it("records what the app reports, with the time of the report", async () => {
    const me = await loggedIn();
    const res = await patch(me, { isFriend: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ isFriend: true });
    expect(await dbUser(me.id)).toMatchObject({ isFriend: true, friendChangedAt: T });

    clock = new Date(T + 1000);
    expect(await (await patch(me, { isFriend: false })).json()).toEqual({ isFriend: false });
    expect((await dbUser(me.id))?.isFriend).toBe(false);
  });

  it("is reflected in GET /api/me", async () => {
    const me = await loggedIn();
    await patch(me, { isFriend: true });
    const res = await app.request("/api/me", { headers: { Cookie: me.cookie } }, env);
    expect(await res.json()).toMatchObject({ isFriend: true });
  });

  it("covers a person who followed before they ever logged in (the webhook ignored them)", async () => {
    await webhook(payload(follow("U-test-late"))); // unknown at the time: ignored
    const me = await loggedIn({ lineUserId: "U-test-late" });
    expect((await dbUser(me.id))?.isFriend).toBe(false);
    await patch(me, { isFriend: true });
    expect((await dbUser(me.id))?.isFriend).toBe(true);
  });

  it("does not override a webhook event that is newer, and answers with the stored state", async () => {
    const me = await loggedIn({ lineUserId: "U-test-a" });
    await webhook(payload(follow("U-test-a", T + 10_000))); // newer than the app's clock
    const res = await patch(me, { isFriend: false });
    expect(await res.json()).toEqual({ isFriend: true });
    expect(await dbUser(me.id)).toMatchObject({ isFriend: true, friendChangedAt: T + 10_000 });
  });

  it("is not undone by an older webhook that arrives afterwards", async () => {
    const me = await loggedIn({ lineUserId: "U-test-a" });
    await patch(me, { isFriend: true });
    await webhook(payload(unfollow("U-test-a", T - 10_000)));
    expect((await dbUser(me.id))?.isFriend).toBe(true);
  });

  it("only ever changes the logged-in user", async () => {
    const me = await loggedIn({ lineUserId: "U-test-a" });
    const other = await createUser({ lineUserId: "U-test-b", isFriend: true });
    await patch(me, { isFriend: true });
    await patch(me, { isFriend: false, id: other.id, userId: other.id, lineUserId: "U-test-b" });
    expect((await dbUser(other.id))?.isFriend).toBe(true);
    expect((await dbUser(other.id))?.friendChangedAt).toBeNull();
  });

  it("is 400 unless isFriend is exactly true or false", async () => {
    const me = await loggedIn();
    for (const body of [
      {},
      { isFriend: "true" },
      { isFriend: 1 },
      { isFriend: null },
      "oops",
      "null",
      "[]",
    ]) {
      const res = await patch(me, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: "invalid_request" } });
    }
    expect((await dbUser(me.id))?.friendChangedAt).toBeNull();
  });
});
