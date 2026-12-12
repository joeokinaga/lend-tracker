import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../app";
import { createSession } from "../auth/session";
import {
  contacts,
  invites,
  loans,
  notificationDeliveries,
  notificationItems,
  sessions,
  users,
} from "../db/schema";
import {
  createContact,
  createDelivery,
  createItem,
  createLoan,
  createUser,
  testDb,
} from "../test/factories";

const NOW = new Date("2026-12-12T00:00:00Z");
const app = createApp({ now: () => NOW });
const COOKIE = "__Host-session";

type Person = { id: string; cookie: string; token: string };

async function person(name: string, lineUserId?: string): Promise<Person> {
  const user = await createUser({ displayName: name, ...(lineUserId ? { lineUserId } : {}) });
  const token = await createSession(testDb(), user.id, NOW);
  return { id: user.id, cookie: `${COOKIE}=${token}`, token };
}

const call = (method: string, path: string, who?: Person, body?: unknown, bindings: Env = env) =>
  app.request(
    path,
    {
      method,
      headers: {
        ...(who ? { Cookie: who.cookie } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    bindings,
  );

const deleteMe = (who?: Person) => call("DELETE", "/api/me", who);

type Snapshot = {
  users: (typeof users.$inferSelect)[];
  sessions: (typeof sessions.$inferSelect)[];
  contacts: (typeof contacts.$inferSelect)[];
  invites: (typeof invites.$inferSelect)[];
  loans: (typeof loans.$inferSelect)[];
  deliveries: (typeof notificationDeliveries.$inferSelect)[];
  items: (typeof notificationItems.$inferSelect)[];
};

const byId = <T extends { id: string }>(rows: T[]) =>
  [...rows].sort((a, b) => a.id.localeCompare(b.id));

/** Every row of every table the account touches, in a stable order. */
async function snapshot(): Promise<Snapshot> {
  const db = testDb();
  return {
    users: byId(await db.select().from(users)),
    sessions: byId(await db.select().from(sessions)),
    contacts: byId(await db.select().from(contacts)),
    invites: byId(await db.select().from(invites)),
    loans: byId(await db.select().from(loans)),
    deliveries: byId(await db.select().from(notificationDeliveries)),
    items: byId(await db.select().from(notificationItems)),
  };
}

const counts = (s: Snapshot) =>
  Object.fromEntries(Object.entries(s).map(([table, rows]) => [table, rows.length]));

/**
 * Three people:
 * - alice leaves. She has contacts, loans, an invite, two sessions, and notifications both ways.
 * - bob is a bystander AND the other side of a link: his contact B1 is linked to alice (alice is
 *   the borrower), and one of alice's contacts is linked to him.
 * - carol is a plain bystander.
 */
async function world() {
  const alice = await person("アリス", "U-test-alice-secret");
  const bob = await person("ボブ", "U-test-bob-secret");
  const carol = await person("キャロル");
  const aliceSecondSession = await createSession(testDb(), alice.id, NOW);

  const linkedFields = {
    linkedAt: "2026-11-20T00:00:00.000Z",
    consentedAt: "2026-11-20T00:00:00.000Z",
    mutedAt: "2026-12-01T00:00:00.000Z",
  };

  // alice's own contacts and loans
  const a1 = await createContact(alice.id, {
    name: "アリスの秘密の相手",
    linkedUserId: bob.id,
    ...linkedFields,
  });
  const a2 = await createContact(alice.id, { name: "アリスの別の相手" });
  await testDb().insert(invites).values({
    contactId: a1.id,
    tokenHash: "hash-alice",
    expiresAt: "2026-12-26T00:00:00.000Z",
    usedAt: "2026-11-20T00:00:00.000Z",
  });
  const la1 = await createLoan(alice.id, a1.id, { memo: "アリスの秘密のメモ", amountYen: 1111 });
  const la2 = await createLoan(alice.id, a2.id, { direction: "borrowed", amountYen: 2222 });

  // bob's contacts and loans: B1 points at alice as the other side
  const b1 = await createContact(bob.id, {
    name: "ボブの相手（アリス）",
    linkedUserId: alice.id,
    ...linkedFields,
  });
  const b2 = await createContact(bob.id, { name: "ボブの別の相手" });
  await testDb().insert(invites).values({
    contactId: b1.id,
    tokenHash: "hash-bob",
    expiresAt: "2026-12-26T00:00:00.000Z",
    usedAt: "2026-11-20T00:00:00.000Z",
  });
  const lb1 = await createLoan(bob.id, b1.id, { memo: "ボブのメモ", amountYen: 3333 });
  const lb2 = await createLoan(bob.id, b2.id, { amountYen: 4444 });

  // carol
  const c1 = await createContact(carol.id, { name: "キャロルの相手" });
  const lc1 = await createLoan(carol.id, c1.id, { amountYen: 5555 });

  // notifications. Deliveries are addressed to a recipient; items point at a loan.
  const dAlice = await createDelivery(alice.id, "2026-12-10"); // to alice (she is bob's borrower)
  const iAliceFromBob = await createItem(dAlice.id, lb1.id, { audience: "borrower", dayOffset: 1 });
  const dBobAboutAlice = await createDelivery(bob.id, "2026-12-10"); // to bob, about alice's loan
  const iBobAboutAlice = await createItem(dBobAboutAlice.id, la1.id, {
    audience: "borrower",
    dayOffset: 3,
  });
  const dBob2 = await createDelivery(bob.id, "2026-12-11"); // bob's own, about his other loan
  const iBob2 = await createItem(dBob2.id, lb2.id, { audience: "forward", dayOffset: 1 });
  const dCarol = await createDelivery(carol.id, "2026-12-10");
  const iCarol = await createItem(dCarol.id, lc1.id, { audience: "forward", dayOffset: 1 });

  return {
    alice,
    bob,
    carol,
    aliceSecondSession,
    a1,
    a2,
    b1,
    b2,
    c1,
    la1,
    la2,
    lb1,
    lb2,
    lc1,
    dAlice,
    dBobAboutAlice,
    dBob2,
    dCarol,
    iAliceFromBob,
    iBobAboutAlice,
    iBob2,
    iCarol,
  };
}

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

describe("DELETE /api/me removes everything of the person who leaves", () => {
  it("answers 204 with no body, drops the cookie and is not cached", async () => {
    const w = await world();
    const res = await deleteMe(w.alice);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(res.headers.get("cache-control")).toBe("no-store");
    // The session cookie is expired in the browser: empty value, Max-Age=0, same scope as set.
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(new RegExp(`^${COOKIE}=;`));
    expect(cookie).toMatch(/Max-Age=0/);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).toMatch(/Secure/i);
  });

  it("deletes the user, sessions, contacts, invites, loans and notification history", async () => {
    const w = await world();
    const before = await snapshot();
    expect(counts(before)).toEqual({
      users: 3,
      sessions: 4,
      contacts: 5,
      invites: 2,
      loans: 5,
      deliveries: 4,
      items: 4,
    });

    await deleteMe(w.alice);
    const after = await snapshot();

    // nothing of alice's is left, table by table
    expect(after.users.map((u) => u.id)).not.toContain(w.alice.id);
    expect(after.sessions.filter((s) => s.userId === w.alice.id)).toEqual([]);
    expect(after.contacts.filter((c) => c.ownerUserId === w.alice.id)).toEqual([]);
    expect(after.invites.filter((i) => i.contactId === w.a1.id || i.contactId === w.a2.id)).toEqual(
      [],
    );
    expect(after.loans.filter((l) => l.ownerUserId === w.alice.id)).toEqual([]);
    expect(after.deliveries.filter((d) => d.recipientUserId === w.alice.id)).toEqual([]);
    // items of her loans (even inside bob's delivery) and items inside her deliveries are gone
    expect(after.items.map((i) => i.id)).not.toContain(w.iBobAboutAlice.id);
    expect(after.items.map((i) => i.id)).not.toContain(w.iAliceFromBob.id);

    // and the exact amount that was removed: 1 user, 2 sessions, 2 contacts, 1 invite,
    // 2 loans, 1 delivery, and 2 items
    expect(counts(after)).toEqual({
      users: 2,
      sessions: 2,
      contacts: 3,
      invites: 1,
      loans: 3,
      deliveries: 3,
      items: 2,
    });
  });

  it("works for someone who has no data at all", async () => {
    const lonely = await person("ひとり");
    expect((await deleteMe(lonely)).status).toBe(204);
    expect(await testDb().select().from(users)).toEqual([]);
  });
});

describe("the other users' data stays exactly as it was", () => {
  it("keeps every row of bob and carol, in count and in content", async () => {
    const w = await world();
    const before = await snapshot();
    await deleteMe(w.alice);
    const after = await snapshot();

    const notAlice = {
      users: before.users.filter((u) => u.id !== w.alice.id),
      sessions: before.sessions.filter((s) => s.userId !== w.alice.id),
      invites: before.invites.filter((i) => i.contactId !== w.a1.id && i.contactId !== w.a2.id),
      loans: before.loans.filter((l) => l.ownerUserId !== w.alice.id),
      deliveries: before.deliveries.filter((d) => d.recipientUserId !== w.alice.id),
      // an item survives unless its loan or its delivery belonged to alice
      items: before.items.filter(
        (i) => i.id !== w.iBobAboutAlice.id && i.id !== w.iAliceFromBob.id,
      ),
    };
    expect(after.users).toEqual(notAlice.users);
    expect(after.sessions).toEqual(notAlice.sessions);
    expect(after.invites).toEqual(notAlice.invites);
    expect(after.loans).toEqual(notAlice.loans);
    expect(after.deliveries).toEqual(notAlice.deliveries);
    expect(after.items).toEqual(notAlice.items);

    // contacts of others: all unchanged except bob's B1, checked in the next test
    const others = (rows: Snapshot["contacts"]) =>
      rows.filter((c) => c.id !== w.b1.id && c.ownerUserId !== w.alice.id);
    expect(others(after.contacts)).toEqual(others(before.contacts));
  });

  it("does not disturb alice, bob or the link between them when carol leaves", async () => {
    const w = await world();
    const before = await snapshot();
    await deleteMe(w.carol);
    const after = await snapshot();

    expect(after.users).toEqual(before.users.filter((u) => u.id !== w.carol.id));
    expect(after.contacts).toEqual(before.contacts.filter((c) => c.ownerUserId !== w.carol.id));
    expect(after.loans).toEqual(before.loans.filter((l) => l.ownerUserId !== w.carol.id));
    expect(after.sessions).toEqual(before.sessions.filter((s) => s.userId !== w.carol.id));
    expect(after.invites).toEqual(before.invites);
    expect(after.items).toEqual(before.items.filter((i) => i.id !== w.iCarol.id));
    expect(after.deliveries).toEqual(
      before.deliveries.filter((d) => d.recipientUserId !== w.carol.id),
    );
  });

  it("leaves bob able to use the app as before", async () => {
    const w = await world();
    await deleteMe(w.alice);
    const me = await call("GET", "/api/me", w.bob);
    expect(me.status).toBe(200);
    const list = (await (await call("GET", "/api/loans", w.bob)).json()) as {
      loans: { amountYen: number }[];
    };
    expect(list.loans.map((l) => l.amountYen).sort()).toEqual([3333, 4444]);
  });
});

describe("a contact that pointed at the person who left", () => {
  it("keeps its row and its loans, but loses the link and everything that identifies them", async () => {
    const w = await world();
    const before = (await snapshot()).contacts.find((c) => c.id === w.b1.id);
    expect(before).toMatchObject({ linkedUserId: w.alice.id });
    expect(before?.linkedAt).not.toBeNull();
    expect(before?.consentedAt).not.toBeNull();
    expect(before?.mutedAt).not.toBeNull();

    await deleteMe(w.alice);
    const snap = await snapshot();
    const b1 = snap.contacts.find((c) => c.id === w.b1.id);

    // bob's record is still there with its name and owner...
    expect(b1).toBeDefined();
    expect(b1).toMatchObject({
      id: w.b1.id,
      ownerUserId: w.bob.id,
      name: "ボブの相手（アリス）",
      createdAt: before?.createdAt,
    });
    // ...but nothing about the other person remains
    expect(b1).toMatchObject({
      linkedUserId: null,
      linkedAt: null,
      consentedAt: null,
      mutedAt: null,
    });
    // ...and bob's loans on it are untouched
    const loan = snap.loans.find((l) => l.id === w.lb1.id);
    expect(loan).toMatchObject({
      ownerUserId: w.bob.id,
      contactId: w.b1.id,
      memo: "ボブのメモ",
      amountYen: 3333,
    });
    // bob's invite for it stays too (it holds only a hash and times)
    expect(snap.invites.filter((i) => i.contactId === w.b1.id)).toHaveLength(1);
  });

  it("shows bob the contact as not linked any more", async () => {
    const w = await world();
    await deleteMe(w.alice);
    const body = (await (await call("GET", "/api/contacts", w.bob)).json()) as {
      contacts: { id: string; isLinked: boolean }[];
    };
    expect(body.contacts.find((c) => c.id === w.b1.id)?.isLinked).toBe(false);
  });

  it("removes only the notifications addressed to the person who left", async () => {
    const w = await world();
    await deleteMe(w.alice);
    const snap = await snapshot();
    // bob's loan lb1 was notified to alice: that history is gone, the loan is not
    expect(snap.items.filter((i) => i.loanId === w.lb1.id)).toEqual([]);
    expect(snap.loans.map((l) => l.id)).toContain(w.lb1.id);
    // bob's delivery about alice's loan stays (it carries no personal data), now without items
    expect(snap.deliveries.map((d) => d.id)).toContain(w.dBobAboutAlice.id);
    expect(snap.items.filter((i) => i.deliveryId === w.dBobAboutAlice.id)).toEqual([]);
  });
});

describe("after the account is gone", () => {
  it("the same cookie is 401 on /api/me, and so is her other session", async () => {
    const w = await world();
    expect((await call("GET", "/api/me", w.alice)).status).toBe(200);
    await deleteMe(w.alice);

    const same = await call("GET", "/api/me", w.alice);
    expect(same.status).toBe(401);
    expect(await same.json()).toMatchObject({ error: { code: "unauthorized" } });
    const other = { ...w.alice, cookie: `${COOKIE}=${w.aliceSecondSession}` };
    expect((await call("GET", "/api/me", other)).status).toBe(401);
  });

  it("deleting a second time with the same cookie is 401 and changes nothing", async () => {
    const w = await world();
    await deleteMe(w.alice);
    const before = await snapshot();
    expect((await deleteMe(w.alice)).status).toBe(401);
    expect(await snapshot()).toEqual(before);
  });

  it("the same LINE user can sign up again, as a new user with none of the old data", async () => {
    const bindings = {
      DB: env.DB,
      LINE_LOGIN_CHANNEL_ID: "test-login-channel",
      ENVIRONMENT: "development",
      AUTH_TEST_MODE: "1",
    } as unknown as Env;
    const login = async () => {
      const res = await call(
        "POST",
        "/api/test/login",
        undefined,
        { lineUserId: "U-test-returning", displayName: "戻った人" },
        bindings,
      );
      const token = /__Host-session=([^;]+)/.exec(res.headers.get("set-cookie") ?? "")?.[1] ?? "";
      return { id: "", token, cookie: `${COOKIE}=${token}` } satisfies Person;
    };

    const first = await login();
    await call("POST", "/api/contacts", first, { name: "消える相手" }, bindings);
    const firstUserId = (await testDb().select().from(users))[0]?.id;
    expect((await call("DELETE", "/api/me", first, undefined, bindings)).status).toBe(204);
    expect(await testDb().select().from(users)).toEqual([]);

    const second = await login();
    const secondUserId = (await testDb().select().from(users))[0]?.id;
    expect(secondUserId).toBeDefined();
    expect(secondUserId).not.toBe(firstUserId);
    const list = (await (
      await call("GET", "/api/contacts", second, undefined, bindings)
    ).json()) as { contacts: unknown[] };
    expect(list.contacts).toEqual([]);
  });
});

describe("without a valid login nothing is deleted", () => {
  it("is 401 with no cookie, an unknown cookie or an expired session", async () => {
    const w = await world();
    const before = await snapshot();

    const expiredUser = await createUser();
    const expiredToken = await createSession(
      testDb(),
      expiredUser.id,
      new Date("2026-01-01T00:00:00Z"),
    );
    const withExpiry = await snapshot();

    for (const who of [
      undefined,
      { id: "x", token: "nope", cookie: `${COOKIE}=nope` },
      { id: expiredUser.id, token: expiredToken, cookie: `${COOKIE}=${expiredToken}` },
      { id: "x", token: "", cookie: `${COOKIE}=` },
    ] satisfies (Person | undefined)[]) {
      const res = await deleteMe(who);
      expect(res.status).toBe(401);
      expect(res.headers.get("set-cookie")).toBeNull();
    }
    expect(await snapshot()).toEqual(withExpiry);
    expect(withExpiry.users.length).toBe(before.users.length + 1);
    expect(w.alice.id).toBeDefined();
  });

  it("ignores a user ID sent in the body or the query: only the session's own user can go", async () => {
    const w = await world();
    const before = await snapshot();
    await call("DELETE", `/api/me?userId=${w.bob.id}`, w.carol, {
      userId: w.bob.id,
      id: w.alice.id,
    });
    const after = await snapshot();
    expect(after.users.map((u) => u.id).sort()).toEqual([w.alice.id, w.bob.id].sort());
    expect(after.contacts.filter((c) => c.ownerUserId === w.bob.id)).toEqual(
      before.contacts.filter((c) => c.ownerUserId === w.bob.id),
    );
  });

  it("rejects other verbs on /api/me for deletion purposes (POST and PUT do nothing)", async () => {
    const w = await world();
    const before = await snapshot();
    await call("POST", "/api/me", w.alice);
    await call("PUT", "/api/me", w.alice);
    expect(await snapshot()).toEqual(before);
  });
});

describe("a failure in the middle leaves nothing half-deleted", () => {
  it("rolls everything back and answers a plain 500 without internals", async () => {
    const w = await world();
    const before = await snapshot();

    // Make the user's deletion (the second statement of the batch) fail after the contacts of
    // other people have already been cleared by the first one.
    await env.DB.exec(
      "CREATE TRIGGER fail_user_delete BEFORE DELETE ON users BEGIN SELECT RAISE(ABORT, 'boom-secret-detail'); END;",
    );
    try {
      const res = await deleteMe(w.alice);
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(JSON.parse(text)).toMatchObject({ error: { code: "server_error" } });
      expect(text).not.toMatch(/boom|secret|trigger|sqlite|SQL|DELETE|UPDATE|at .*\.ts/i);
      expect(res.headers.get("set-cookie")).toBeNull();

      // not one row changed, in particular bob's B1 still has its link and consent
      const after = await snapshot();
      expect(after).toEqual(before);
      expect(after.contacts.find((c) => c.id === w.b1.id)).toMatchObject({
        linkedUserId: w.alice.id,
      });
      expect((await call("GET", "/api/me", w.alice)).status).toBe(200);
    } finally {
      await env.DB.exec("DROP TRIGGER fail_user_delete;");
    }

    // and once the problem is gone, the same request works
    expect((await deleteMe(w.alice)).status).toBe(204);
  });
});

describe("logs", () => {
  it("never contain LINE user IDs, names, memos or internal IDs, on success or failure", async () => {
    const w = await world();
    await call("GET", "/api/me", w.alice);
    await deleteMe(w.alice);
    await deleteMe(w.alice); // 401
    await deleteMe(undefined); // 401

    // Start over so the second world's fixed LINE IDs do not collide with the first one.
    await testDb().delete(users);
    const w2 = await world();
    await env.DB.exec(
      "CREATE TRIGGER fail_user_delete BEFORE DELETE ON users BEGIN SELECT RAISE(ABORT, 'boom-secret-detail'); END;",
    );
    try {
      await deleteMe(w2.alice); // 500
    } finally {
      await env.DB.exec("DROP TRIGGER fail_user_delete;");
    }

    const output = logged.join("\n");
    for (const secret of [
      "U-test-alice-secret",
      "U-test-bob-secret",
      "アリス",
      "ボブ",
      "秘密",
      "メモ",
      "boom-secret-detail",
      w.alice.id,
      w.bob.id,
      w.a1.id,
      w.la1.id,
      w.alice.token,
      w2.alice.id,
    ]) {
      expect(output).not.toContain(secret);
    }
  });
});

describe("the data stays consistent for the person who stays", () => {
  it("leaves no row anywhere that points at a user that no longer exists", async () => {
    const w = await world();
    await deleteMe(w.alice);
    const check = await env.DB.prepare("PRAGMA foreign_key_check").all();
    expect(check.results).toEqual([]);
    const snap = await snapshot();
    const userIds = new Set(snap.users.map((u) => u.id));
    expect(snap.sessions.every((s) => userIds.has(s.userId))).toBe(true);
    expect(snap.contacts.every((c) => userIds.has(c.ownerUserId))).toBe(true);
    expect(snap.contacts.every((c) => c.linkedUserId === null || userIds.has(c.linkedUserId))).toBe(
      true,
    );
    expect(snap.loans.every((l) => userIds.has(l.ownerUserId))).toBe(true);
    expect(snap.deliveries.every((d) => userIds.has(d.recipientUserId))).toBe(true);
    // every remaining loan still has a contact of the same owner (the composite foreign key)
    expect(
      snap.loans.every((l) =>
        snap.contacts.some((c) => c.id === l.contactId && c.ownerUserId === l.ownerUserId),
      ),
    ).toBe(true);
  });
});
