import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../app";
import { createSession } from "../auth/session";
import { contacts, invites, loans, users } from "../db/schema";
import { createContact, createLoan, createUser, testDb } from "../test/factories";

const NOW = new Date("2026-12-12T00:00:00Z");
const app = createApp({ now: () => NOW });

const COOKIE = "__Host-session";

type Person = { id: string; cookie: string };

// A user who is already logged in. The session is created directly (LINE is not involved).
async function person(name: string, lineUserId?: string): Promise<Person> {
  const user = await createUser({ displayName: name, ...(lineUserId ? { lineUserId } : {}) });
  const token = await createSession(testDb(), user.id, NOW);
  return { id: user.id, cookie: `${COOKIE}=${token}` };
}

const request = (method: string, path: string, who?: Person, body?: unknown) =>
  app.request(
    path,
    {
      method,
      headers: {
        ...(who ? { Cookie: who.cookie } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined
        ? {}
        : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    },
    env,
  );

const listNames = async (who: Person) =>
  (
    (await (await request("GET", "/api/contacts", who)).json()) as { contacts: { name: string }[] }
  ).contacts.map((c) => c.name);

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

describe("every contacts endpoint needs a login", () => {
  const calls: [string, string, unknown][] = [
    ["GET", "/api/contacts", undefined],
    ["POST", "/api/contacts", { name: "田中" }],
    ["PATCH", "/api/contacts/some-id", { name: "田中" }],
    ["DELETE", "/api/contacts/some-id", undefined],
  ];

  for (const [method, path, body] of calls) {
    it(`${method} ${path} is 401 without a session`, async () => {
      const res = await request(method, path, undefined, body);
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ error: { code: "unauthorized" } });
    });
  }

  it("is 401 with an unknown session token", async () => {
    const res = await request("GET", "/api/contacts", { id: "x", cookie: `${COOKIE}=nope` });
    expect(res.status).toBe(401);
  });

  it("is 401 with an expired session", async () => {
    const user = await createUser();
    const token = await createSession(testDb(), user.id, new Date("2026-01-01T00:00:00Z"));
    const res = await request("GET", "/api/contacts", {
      id: user.id,
      cookie: `${COOKIE}=${token}`,
    });
    expect(res.status).toBe(401);
  });
});

describe("GET /api/contacts", () => {
  it("is an empty list for a new user", async () => {
    const me = await person("自分");
    const res = await request("GET", "/api/contacts", me);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ contacts: [] });
  });

  it("returns only my own contacts, never another user's", async () => {
    const me = await person("自分");
    const other = await person("他人");
    await createContact(me.id, { name: "私の相手" });
    await createContact(other.id, { name: "他人の相手" });

    expect(await listNames(me)).toEqual(["私の相手"]);
    expect(await listNames(other)).toEqual(["他人の相手"]);
  });

  it("is sorted by name, then by creation", async () => {
    const me = await person("自分");
    for (const name of ["c", "a", "b", "a"]) await createContact(me.id, { name });
    expect(await listNames(me)).toEqual(["a", "a", "b", "c"]);
  });

  it("shows only id, name, isLinked and createdAt", async () => {
    const me = await person("自分");
    const partner = await createUser({
      displayName: "連携相手の本名",
      lineUserId: "U-test-partner",
    });
    const unlinked = await createContact(me.id, { name: "未連携" });
    const linked = await createContact(me.id, {
      name: "連携済み",
      linkedUserId: partner.id,
      linkedAt: NOW.toISOString(),
      consentedAt: NOW.toISOString(),
      mutedAt: NOW.toISOString(),
    });

    const res = await request("GET", "/api/contacts", me);
    const body = (await res.json()) as { contacts: Record<string, unknown>[] };
    for (const c of body.contacts) {
      expect(Object.keys(c).sort()).toEqual(["createdAt", "id", "isLinked", "name"]);
    }
    expect(body.contacts.find((c) => c.id === unlinked.id)?.isLinked).toBe(false);
    expect(body.contacts.find((c) => c.id === linked.id)?.isLinked).toBe(true);
    // Who the contact is linked to, and whether they muted notifications, is not revealed.
    const text = JSON.stringify(body);
    expect(text).not.toMatch(/連携相手の本名|U-test-partner|mutedAt|linkedUserId|ownerUserId/);
    expect(text).not.toContain(partner.id);
  });

  it("does not list contacts where I am the linked counterpart", async () => {
    const owner = await person("貸した人");
    const counterpart = await person("借りた人");
    await createContact(owner.id, { name: "借りた人の呼び名", linkedUserId: counterpart.id });
    expect(await listNames(counterpart)).toEqual([]);
  });
});

describe("POST /api/contacts", () => {
  it("creates a contact owned by the logged-in user and returns 201", async () => {
    const me = await person("自分");
    const res = await request("POST", "/api/contacts", me, { name: "ケンタ（バイト）" });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; name: string; isLinked: boolean };
    expect(body).toMatchObject({ name: "ケンタ（バイト）", isLinked: false });

    const [row] = await testDb().select().from(contacts).where(eq(contacts.id, body.id));
    expect(row?.ownerUserId).toBe(me.id);
    expect(row?.linkedUserId).toBeNull();
    expect(await listNames(me)).toEqual(["ケンタ（バイト）"]);
  });

  it("ignores owner and link fields in the body", async () => {
    const me = await person("自分");
    const other = await person("他人");
    const res = await request("POST", "/api/contacts", me, {
      name: "なりすまし",
      ownerUserId: other.id,
      linkedUserId: other.id,
      consentedAt: NOW.toISOString(),
    });
    expect(res.status).toBe(201);
    const [row] = await testDb().select().from(contacts);
    expect(row).toMatchObject({ ownerUserId: me.id, linkedUserId: null, consentedAt: null });
    expect(await listNames(other)).toEqual([]);
  });

  it("trims the name and accepts duplicates (two friends can share a name)", async () => {
    const me = await person("自分");
    await request("POST", "/api/contacts", me, { name: "  田中  " });
    await request("POST", "/api/contacts", me, { name: "田中" });
    expect(await listNames(me)).toEqual(["田中", "田中"]);
  });

  describe("name length boundary (1 to 50 characters)", () => {
    it("accepts 1 and 50 characters", async () => {
      const me = await person("自分");
      for (const name of ["あ", "あ".repeat(50)]) {
        expect((await request("POST", "/api/contacts", me, { name })).status).toBe(201);
      }
    });

    it("rejects 0, blank and 51 characters", async () => {
      const me = await person("自分");
      for (const name of ["", "   ", "　", "あ".repeat(51)]) {
        const res = await request("POST", "/api/contacts", me, { name });
        expect(res.status, JSON.stringify(name)).toBe(400);
        expect(await res.json()).toMatchObject({ error: { code: "invalid_request" } });
      }
      expect(await listNames(me)).toEqual([]);
    });
  });

  it("rejects a missing, non-string or unreadable body with 400", async () => {
    const me = await person("自分");
    for (const body of [
      {},
      { name: 1 },
      { name: null },
      { name: ["a"] },
      "not json",
      "null",
      "[]",
    ]) {
      expect((await request("POST", "/api/contacts", me, body)).status).toBe(400);
    }
    expect(await listNames(me)).toEqual([]);
  });
});

describe("PATCH /api/contacts/:id", () => {
  it("renames my contact and bumps updated_at", async () => {
    const me = await person("自分");
    const contact = await createContact(me.id, { name: "旧名" });
    const res = await request("PATCH", `/api/contacts/${contact.id}`, me, { name: " 新名 " });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: contact.id, name: "新名" });
    const [row] = await testDb().select().from(contacts).where(eq(contacts.id, contact.id));
    expect(row?.name).toBe("新名");
    expect(row?.updatedAt).toBe(NOW.toISOString());
  });

  it("changes nothing but the name, even if the body tries", async () => {
    const me = await person("自分");
    const other = await person("他人");
    const contact = await createContact(me.id, { name: "旧名" });
    await request("PATCH", `/api/contacts/${contact.id}`, me, {
      name: "新名",
      ownerUserId: other.id,
      linkedUserId: other.id,
      consentedAt: NOW.toISOString(),
      mutedAt: NOW.toISOString(),
    });
    const [row] = await testDb().select().from(contacts).where(eq(contacts.id, contact.id));
    expect(row).toMatchObject({
      name: "新名",
      ownerUserId: me.id,
      linkedUserId: null,
      consentedAt: null,
      mutedAt: null,
    });
  });

  it("is 404 for another user's contact, and leaves it unchanged", async () => {
    const me = await person("自分");
    const other = await person("他人");
    const theirs = await createContact(other.id, { name: "他人の相手" });
    const res = await request("PATCH", `/api/contacts/${theirs.id}`, me, { name: "乗っ取り" });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: "not_found" } });
    const [row] = await testDb().select().from(contacts).where(eq(contacts.id, theirs.id));
    expect(row?.name).toBe("他人の相手");
  });

  it("answers another user's contact exactly like one that does not exist", async () => {
    const me = await person("自分");
    const other = await person("他人");
    const theirs = await createContact(other.id);
    const a = await request("PATCH", `/api/contacts/${theirs.id}`, me, { name: "x" });
    const b = await request("PATCH", "/api/contacts/00000000-0000-0000-0000-000000000000", me, {
      name: "x",
    });
    expect(a.status).toBe(b.status);
    expect(await a.json()).toEqual(await b.json());
  });

  it("is 404 for the linked counterpart (they cannot edit the owner's contact)", async () => {
    const owner = await person("貸した人");
    const counterpart = await person("借りた人");
    const contact = await createContact(owner.id, {
      name: "元の呼び名",
      linkedUserId: counterpart.id,
    });
    const res = await request("PATCH", `/api/contacts/${contact.id}`, counterpart, {
      name: "変更",
    });
    expect(res.status).toBe(404);
    const [row] = await testDb().select().from(contacts).where(eq(contacts.id, contact.id));
    expect(row?.name).toBe("元の呼び名");
  });

  it("is 400 for an invalid name and 404 for an unknown ID", async () => {
    const me = await person("自分");
    const contact = await createContact(me.id, { name: "旧名" });
    expect((await request("PATCH", `/api/contacts/${contact.id}`, me, { name: "" })).status).toBe(
      400,
    );
    expect((await request("PATCH", "/api/contacts/unknown", me, { name: "x" })).status).toBe(404);
    expect(await listNames(me)).toEqual(["旧名"]);
  });
});

describe("DELETE /api/contacts/:id", () => {
  it("deletes my contact with 204, and its invites with it", async () => {
    const me = await person("自分");
    const contact = await createContact(me.id);
    await testDb().insert(invites).values({
      contactId: contact.id,
      tokenHash: "hash-1",
      expiresAt: "2026-12-26T00:00:00.000Z",
    });

    const res = await request("DELETE", `/api/contacts/${contact.id}`, me);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(await listNames(me)).toEqual([]);
    expect(await testDb().select().from(invites)).toHaveLength(0);
  });

  it("is 409 while a loan remains, keeps everything, and works after the loan is gone", async () => {
    const me = await person("自分");
    const contact = await createContact(me.id, { name: "貸し借りあり" });
    const loan = await createLoan(me.id, contact.id);

    const blocked = await request("DELETE", `/api/contacts/${contact.id}`, me);
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({ error: { code: "contact_has_loans" } });
    expect(await listNames(me)).toEqual(["貸し借りあり"]);
    expect(await testDb().select().from(loans)).toHaveLength(1);

    await testDb().delete(loans).where(eq(loans.id, loan.id));
    expect((await request("DELETE", `/api/contacts/${contact.id}`, me)).status).toBe(204);
  });

  it("is 409 even when the only loan is already returned", async () => {
    const me = await person("自分");
    const contact = await createContact(me.id);
    await createLoan(me.id, contact.id, { returnedAt: NOW.toISOString() });
    expect((await request("DELETE", `/api/contacts/${contact.id}`, me)).status).toBe(409);
  });

  it("can delete a linked contact that has no loans", async () => {
    const me = await person("自分");
    const partner = await person("相手");
    const contact = await createContact(me.id, { linkedUserId: partner.id });
    expect((await request("DELETE", `/api/contacts/${contact.id}`, me)).status).toBe(204);
    // The counterpart's own account is untouched.
    expect(await testDb().select().from(users).where(eq(users.id, partner.id))).toHaveLength(1);
  });

  it("is 404 for another user's contact, even one that has loans (never 409)", async () => {
    const me = await person("自分");
    const other = await person("他人");
    const withLoans = await createContact(other.id, { name: "貸し借りあり" });
    await createLoan(other.id, withLoans.id);
    const withoutLoans = await createContact(other.id, { name: "貸し借りなし" });

    const a = await request("DELETE", `/api/contacts/${withLoans.id}`, me);
    const b = await request("DELETE", `/api/contacts/${withoutLoans.id}`, me);
    const c = await request("DELETE", "/api/contacts/unknown", me);
    for (const res of [a, b, c]) expect(res.status).toBe(404);
    expect(await a.json()).toEqual(await c.json());
    expect(await listNames(other)).toEqual(["貸し借りあり", "貸し借りなし"]);
  });

  it("is 404 for the linked counterpart", async () => {
    const owner = await person("貸した人");
    const counterpart = await person("借りた人");
    const contact = await createContact(owner.id, { linkedUserId: counterpart.id });
    expect((await request("DELETE", `/api/contacts/${contact.id}`, counterpart)).status).toBe(404);
    expect(await listNames(owner)).toHaveLength(1);
  });

  it("is 404 the second time", async () => {
    const me = await person("自分");
    const contact = await createContact(me.id);
    await request("DELETE", `/api/contacts/${contact.id}`, me);
    expect((await request("DELETE", `/api/contacts/${contact.id}`, me)).status).toBe(404);
  });
});

describe("responses and logs", () => {
  it("are marked no-store", async () => {
    const me = await person("自分");
    const res = await request("GET", "/api/contacts", me);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("never log contact names or user data, on success or on failure", async () => {
    const me = await person("自分", "U-test-secret-line-id");
    const other = await person("他人");
    const theirs = await createContact(other.id, { name: "他人の秘密の名前" });

    const created = await request("POST", "/api/contacts", me, { name: "秘密の呼び名" });
    const { id } = (await created.json()) as { id: string };
    await createLoan(me.id, id);
    await request("GET", "/api/contacts", me);
    await request("PATCH", `/api/contacts/${id}`, me, { name: "秘密の新しい呼び名" });
    await request("PATCH", `/api/contacts/${theirs.id}`, me, { name: "秘密の乗っ取り" });
    await request("DELETE", `/api/contacts/${id}`, me); // 409
    await request("DELETE", `/api/contacts/${theirs.id}`, me); // 404
    await request("POST", "/api/contacts", me, { name: "" }); // 400

    const output = logged.join("\n");
    for (const secret of ["秘密", "U-test-secret-line-id", me.id, other.id, id, theirs.id]) {
      expect(output).not.toContain(secret);
    }
  });
});
