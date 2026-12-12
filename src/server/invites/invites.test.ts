import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../app";
import { createSession } from "../auth/session";
import { sha256Hex } from "../auth/token";
import { contacts, invites, users } from "../db/schema";
import { createContact, createLoan, createUser, testDb } from "../test/factories";

// 2026-12-12 09:00 JST.
const NOW = new Date("2026-12-12T00:00:00Z");
let clock = NOW;
const app = createApp({ now: () => clock });
const COOKIE = "__Host-session";
const DAY_MS = 24 * 60 * 60 * 1000;

type Person = { id: string; cookie: string };

async function person(
  name: string,
  overrides: Partial<typeof users.$inferInsert> = {},
): Promise<Person> {
  const user = await createUser({ displayName: name, ...overrides });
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

const issue = async (owner: Person, contactId: string) => {
  const res = await request("POST", `/api/contacts/${contactId}/invites`, owner);
  expect(res.status).toBe(201);
  return (await res.json()) as { token: string; expiresAt: string };
};
const view = (who: Person | undefined, token: string) =>
  request("GET", `/api/invites/${token}`, who);
const accept = (who: Person | undefined, token: string, body: unknown = { consent: true }) =>
  request("POST", `/api/invites/${token}/accept`, who, body);

const dbContact = async (id: string) =>
  (await testDb().select().from(contacts).where(eq(contacts.id, id)))[0];
const allInvites = () => testDb().select().from(invites);
const errorCode = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;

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

describe("every invitation endpoint needs a login", () => {
  const calls: [string, string, unknown][] = [
    ["POST", "/api/contacts/some-id/invites", undefined],
    ["GET", "/api/invites/some-token", undefined],
    ["POST", "/api/invites/some-token/accept", { consent: true }],
  ];
  for (const [method, path, body] of calls) {
    it(`${method} ${path} is 401 without a session`, async () => {
      const res = await request(method, path, undefined, body);
      expect(res.status).toBe(401);
      expect(await errorCode(res)).toBe("unauthorized");
    });
  }
});

describe("POST /api/contacts/:id/invites (the owner issues a link)", () => {
  it("returns a token and an expiry 14 days ahead, and stores only the token's hash", async () => {
    const owner = await person("貸した人");
    const contact = await createContact(owner.id);
    const { token, expiresAt } = await issue(owner, contact.id);

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 random bytes, base64url
    expect(expiresAt).toBe(new Date(NOW.getTime() + 14 * DAY_MS).toISOString());
    const [row] = await allInvites();
    expect(row).toMatchObject({
      contactId: contact.id,
      tokenHash: await sha256Hex(token),
      expiresAt,
      usedAt: null,
    });
    expect(JSON.stringify(row)).not.toContain(token);
    expect((await dbContact(contact.id))?.linkedUserId).toBeNull();
  });

  it("gives every invitation a different token", async () => {
    const owner = await person("貸した人");
    const contact = await createContact(owner.id);
    const a = await issue(owner, contact.id);
    const b = await issue(owner, contact.id);
    expect(a.token).not.toBe(b.token);
  });

  it("makes the earlier unused links expire at once, leaving exactly one valid link", async () => {
    const owner = await person("貸した人");
    const reader = await person("読む人");
    const contact = await createContact(owner.id);
    const first = await issue(owner, contact.id);
    expect((await view(reader, first.token)).status).toBe(200);

    clock = new Date(NOW.getTime() + 1000);
    const second = await issue(owner, contact.id);

    const old = await view(reader, first.token);
    expect(old.status).toBe(410); // replaced: "expired", not "unknown"
    expect((await view(reader, second.token)).status).toBe(200);
    const stored = await allInvites();
    expect(stored).toHaveLength(2);
    expect(stored.filter((i) => i.expiresAt > clock.toISOString())).toHaveLength(1);
  });

  it("does not touch invitations that were already used, or another contact's invitations", async () => {
    const owner = await person("貸した人");
    const friend = await person("借りた人");
    const a = await createContact(owner.id, { name: "A" });
    const b = await createContact(owner.id, { name: "B" });
    const used = await issue(owner, a.id);
    await accept(friend, used.token);
    const other = await issue(owner, b.id);
    const usedRow = (await allInvites()).find((i) => i.contactId === a.id);

    // A is linked now, so a new invitation for it is refused and changes nothing;
    // B's second invitation does not disturb A's used one.
    await issue(owner, b.id);
    expect((await view(friend, other.token)).status).toBe(410);
    expect((await allInvites()).find((i) => i.id === usedRow?.id)).toEqual(usedRow);
  });

  it("is 404 for another user's contact, exactly like one that does not exist", async () => {
    const me = await person("自分");
    const other = await person("他人");
    const theirs = await createContact(other.id);
    const a = await request("POST", `/api/contacts/${theirs.id}/invites`, me);
    const b = await request("POST", "/api/contacts/unknown/invites", me);
    expect(a.status).toBe(404);
    expect(await a.json()).toEqual(await b.json());
    expect(await allInvites()).toEqual([]);
  });

  it("is 404 for the linked counterpart (they cannot issue links for the owner's contact)", async () => {
    const owner = await person("貸した人");
    const counterpart = await person("借りた人");
    const contact = await createContact(owner.id, { linkedUserId: counterpart.id });
    expect((await request("POST", `/api/contacts/${contact.id}/invites`, counterpart)).status).toBe(
      404,
    );
    expect(await allInvites()).toEqual([]);
  });

  it("is 409 for a contact that already has a counterpart, and issues nothing", async () => {
    const owner = await person("貸した人");
    const counterpart = await person("借りた人");
    const contact = await createContact(owner.id, { linkedUserId: counterpart.id });
    const res = await request("POST", `/api/contacts/${contact.id}/invites`, owner);
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe("contact_already_linked");
    expect(await allInvites()).toEqual([]);
  });

  it("works again once the counterpart has left (their account deleted)", async () => {
    const owner = await person("貸した人");
    const friend = await person("借りた人");
    const contact = await createContact(owner.id);
    await accept(friend, (await issue(owner, contact.id)).token);
    expect((await request("POST", `/api/contacts/${contact.id}/invites`, owner)).status).toBe(409);

    expect((await request("DELETE", "/api/me", friend)).status).toBe(204);
    expect((await request("POST", `/api/contacts/${contact.id}/invites`, owner)).status).toBe(201);
  });
});

describe("GET /api/invites/:token (open the link)", () => {
  it("shows who invited, until when, and nothing about the contact", async () => {
    const owner = await person("山田太郎");
    const reader = await person("読む人");
    const contact = await createContact(owner.id, { name: "秘密の呼び名" });
    await createLoan(owner.id, contact.id, { memo: "秘密のメモ", amountYen: 7777 });
    const { token, expiresAt } = await issue(owner, contact.id);

    const res = await view(reader, token);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ inviterName: "山田太郎", expiresAt, isOwnInvite: false });
    expect(text).not.toMatch(/秘密|7777|U-test|ownerUserId|contactId|linkedUserId/);
    expect(text).not.toContain(contact.id);
    expect(text).not.toContain(owner.id);
  });

  it("tells the owner it is their own link", async () => {
    const owner = await person("貸した人");
    const contact = await createContact(owner.id);
    const { token } = await issue(owner, contact.id);
    expect(await (await view(owner, token)).json()).toMatchObject({ isOwnInvite: true });
  });

  it("is 404 for an unknown token, including near-misses", async () => {
    const owner = await person("貸した人");
    const reader = await person("読む人");
    const { token } = await issue(owner, (await createContact(owner.id)).id);
    for (const bad of [
      "unknown",
      `${token}x`,
      token.slice(1),
      token.toUpperCase(),
      await sha256Hex(token),
    ]) {
      const res = await view(reader, bad);
      expect(res.status, bad).toBe(404);
      expect(await errorCode(res)).toBe("invite_not_found");
    }
  });

  describe("expiry boundary (14 days)", () => {
    it("is still valid one millisecond before the expiry", async () => {
      const owner = await person("貸した人");
      const reader = await person("読む人");
      const { token } = await issue(owner, (await createContact(owner.id)).id);
      clock = new Date(NOW.getTime() + 14 * DAY_MS - 1);
      expect((await view(reader, token)).status).toBe(200);
    });

    it("is gone (410) exactly at the expiry, and after it", async () => {
      const owner = await person("貸した人");
      const reader = await person("読む人");
      const { token } = await issue(owner, (await createContact(owner.id)).id);
      clock = new Date(NOW.getTime() + 14 * DAY_MS);
      const res = await view(reader, token);
      expect(res.status).toBe(410);
      expect(await errorCode(res)).toBe("invite_gone");
      clock = new Date(NOW.getTime() + 20 * DAY_MS); // well after, still inside the session's 30 days
      expect((await view(reader, token)).status).toBe(410);
    });
  });

  it("is gone (410) once used", async () => {
    const owner = await person("貸した人");
    const friend = await person("借りた人");
    const { token } = await issue(owner, (await createContact(owner.id)).id);
    await accept(friend, token);
    expect((await view(friend, token)).status).toBe(410);
    expect((await view(owner, token)).status).toBe(410);
  });

  it("is 404 once the owner deleted the contact", async () => {
    const owner = await person("貸した人");
    const reader = await person("読む人");
    const contact = await createContact(owner.id);
    const { token } = await issue(owner, contact.id);
    expect((await request("DELETE", `/api/contacts/${contact.id}`, owner)).status).toBe(204);
    expect((await view(reader, token)).status).toBe(404);
  });
});

describe("POST /api/invites/:token/accept", () => {
  it("links the contact to the accepting user, records the consent and uses up the link", async () => {
    const owner = await person("貸した人");
    const friend = await person("借りた人");
    const contact = await createContact(owner.id, { name: "ケンタ" });
    const { token } = await issue(owner, contact.id);

    const res = await accept(friend, token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ inviterName: "貸した人" });

    expect(await dbContact(contact.id)).toMatchObject({
      ownerUserId: owner.id,
      name: "ケンタ",
      linkedUserId: friend.id,
      linkedAt: NOW.toISOString(),
      consentedAt: NOW.toISOString(),
      mutedAt: null,
      updatedAt: NOW.toISOString(),
    });
    expect((await allInvites())[0]?.usedAt).toBe(NOW.toISOString());
    // the owner now sees the contact as linked
    const list = (await (await request("GET", "/api/contacts", owner)).json()) as {
      contacts: { isLinked: boolean }[];
    };
    expect(list.contacts[0]?.isLinked).toBe(true);
  });

  it("does not require the accepting user to be a friend of the official account yet", async () => {
    const owner = await person("貸した人");
    const friend = await person("借りた人", { isFriend: false });
    const { token } = await issue(owner, (await createContact(owner.id)).id);
    expect((await accept(friend, token)).status).toBe(200);
  });

  it("gives the accepting user no access to the owner's data", async () => {
    const owner = await person("貸した人");
    const friend = await person("借りた人");
    const contact = await createContact(owner.id);
    const loan = await createLoan(owner.id, contact.id);
    await accept(friend, (await issue(owner, contact.id)).token);

    expect(await (await request("GET", "/api/contacts", friend)).json()).toEqual({ contacts: [] });
    expect(await (await request("GET", "/api/loans", friend)).json()).toEqual({ loans: [] });
    expect((await request("GET", `/api/loans/${loan.id}`, friend)).status).toBe(404);
    expect(
      (await request("PATCH", `/api/contacts/${contact.id}`, friend, { name: "x" })).status,
    ).toBe(404);
  });

  describe("consent must be exactly true", () => {
    for (const [label, body] of [
      ["missing", {}],
      ["false", { consent: false }],
      ["the string 'true'", { consent: "true" }],
      ["the number 1", { consent: 1 }],
      ["null", { consent: null }],
      ["not an object", "null"],
      ["not JSON", "oops"],
    ] as [string, unknown][]) {
      it(`rejects ${label} with 400 and links nothing`, async () => {
        const owner = await person("貸した人");
        const friend = await person("借りた人");
        const contact = await createContact(owner.id);
        const { token } = await issue(owner, contact.id);

        const res = await accept(friend, token, body);
        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({
          error: { code: "invalid_request", fields: { consent: expect.any(String) } },
        });
        expect((await dbContact(contact.id))?.linkedUserId).toBeNull();
        expect((await allInvites())[0]?.usedAt).toBeNull();
        // and the link still works afterwards
        expect((await accept(friend, token)).status).toBe(200);
      });
    }

    it("is checked before the token, so a bad body never reveals whether a token exists", async () => {
      const friend = await person("借りた人");
      const res = await accept(friend, "no-such-token", { consent: false });
      expect(res.status).toBe(400);
    });
  });

  it("is 404 for an unknown token", async () => {
    const friend = await person("借りた人");
    const res = await accept(friend, "no-such-token");
    expect(res.status).toBe(404);
    expect(await errorCode(res)).toBe("invite_not_found");
  });

  describe("the owner's own link", () => {
    it("cannot be accepted (403), changes nothing, and can still be used by someone else", async () => {
      const owner = await person("貸した人");
      const friend = await person("借りた人");
      const contact = await createContact(owner.id);
      const { token } = await issue(owner, contact.id);

      const res = await accept(owner, token);
      expect(res.status).toBe(403);
      expect(await errorCode(res)).toBe("own_invite");
      expect((await dbContact(contact.id))?.linkedUserId).toBeNull();
      expect((await allInvites())[0]?.usedAt).toBeNull();
      expect((await accept(friend, token)).status).toBe(200);
    });
  });

  describe("a link can be used only once", () => {
    it("is gone (410) for the same user the second time and for anyone else", async () => {
      const owner = await person("貸した人");
      const first = await person("最初の人");
      const second = await person("二人目");
      const contact = await createContact(owner.id);
      const { token } = await issue(owner, contact.id);
      await accept(first, token);

      expect((await accept(first, token)).status).toBe(410);
      expect((await accept(second, token)).status).toBe(410);
      expect((await dbContact(contact.id))?.linkedUserId).toBe(first.id);
    });

    it("cannot link again after the contact became unlinked (the used link stays dead)", async () => {
      const owner = await person("貸した人");
      const first = await person("最初の人");
      const second = await person("二人目");
      const contact = await createContact(owner.id);
      const { token } = await issue(owner, contact.id);
      await accept(first, token);
      // the counterpart unlinks later (a later task); simulate the resulting state
      await testDb()
        .update(contacts)
        .set({ linkedUserId: null, linkedAt: null, consentedAt: null })
        .where(eq(contacts.id, contact.id));

      const res = await accept(second, token);
      expect(res.status).toBe(410);
      expect(await dbContact(contact.id)).toMatchObject({
        linkedUserId: null,
        linkedAt: null,
        consentedAt: null,
      });
    });

    it("lets exactly one of two people win when they accept at the same moment", async () => {
      const owner = await person("貸した人");
      const a = await person("Aさん");
      const b = await person("Bさん");
      const contact = await createContact(owner.id);
      const { token } = await issue(owner, contact.id);

      const [ra, rb] = await Promise.all([accept(a, token), accept(b, token)]);
      expect([ra.status, rb.status].sort()).toEqual([200, 410]);
      const winner = ra.status === 200 ? a : b;
      expect((await dbContact(contact.id))?.linkedUserId).toBe(winner.id);
      expect((await allInvites()).filter((i) => i.usedAt !== null)).toHaveLength(1);
    });

    it("lets exactly one win even when the same person double-submits", async () => {
      const owner = await person("貸した人");
      const friend = await person("借りた人");
      const contact = await createContact(owner.id);
      const { token } = await issue(owner, contact.id);
      const results = await Promise.all([
        accept(friend, token),
        accept(friend, token),
        accept(friend, token),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 410, 410]);
      expect((await dbContact(contact.id))?.linkedUserId).toBe(friend.id);
    });
  });

  describe("expiry boundary", () => {
    it("works one millisecond before the expiry", async () => {
      const owner = await person("貸した人");
      const friend = await person("借りた人");
      const contact = await createContact(owner.id);
      const { token } = await issue(owner, contact.id);
      clock = new Date(NOW.getTime() + 14 * DAY_MS - 1);
      expect((await accept(friend, token)).status).toBe(200);
    });

    it("is gone (410) exactly at the expiry and links nothing", async () => {
      const owner = await person("貸した人");
      const friend = await person("借りた人");
      const contact = await createContact(owner.id);
      const { token } = await issue(owner, contact.id);
      clock = new Date(NOW.getTime() + 14 * DAY_MS);
      expect((await accept(friend, token)).status).toBe(410);
      expect((await dbContact(contact.id))?.linkedUserId).toBeNull();
    });

    it("is gone (410) for a link that was replaced by a newer one", async () => {
      const owner = await person("貸した人");
      const friend = await person("借りた人");
      const contact = await createContact(owner.id);
      const old = await issue(owner, contact.id);
      clock = new Date(NOW.getTime() + 1000);
      const fresh = await issue(owner, contact.id);
      expect((await accept(friend, old.token)).status).toBe(410);
      expect((await accept(friend, fresh.token)).status).toBe(200);
    });
  });

  describe("conflicts", () => {
    it("is 409 when the contact already has another counterpart, and keeps the link unused", async () => {
      const owner = await person("貸した人");
      const first = await person("先の人");
      const late = await person("後の人");
      const contact = await createContact(owner.id, { linkedUserId: first.id });
      // an unused invitation for an already linked contact can only exist from outside the API
      await testDb()
        .insert(invites)
        .values({
          contactId: contact.id,
          tokenHash: await sha256Hex("planted-token"),
          expiresAt: new Date(NOW.getTime() + DAY_MS).toISOString(),
        });

      const res = await accept(late, "planted-token");
      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("contact_already_linked");
      expect((await dbContact(contact.id))?.linkedUserId).toBe(first.id);
      expect((await allInvites())[0]?.usedAt).toBeNull();
    });

    it("is 409 when this person is already linked to the same owner through another contact", async () => {
      const owner = await person("貸した人");
      const friend = await person("借りた人");
      const saved = await createContact(owner.id, { name: "保存済み", linkedUserId: friend.id });
      const duplicate = await createContact(owner.id, { name: "同じ人をもう一度" });
      const { token } = await issue(owner, duplicate.id);

      const res = await accept(friend, token);
      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("already_linked_to_inviter");
      // the failed attempt wrote nothing: the duplicate stays unlinked and the link unused
      expect((await dbContact(duplicate.id))?.linkedUserId).toBeNull();
      expect((await allInvites())[0]?.usedAt).toBeNull();
      expect((await dbContact(saved.id))?.linkedUserId).toBe(friend.id);
    });

    it("lets one person be the counterpart of different owners' contacts", async () => {
      const ownerA = await person("貸した人A");
      const ownerB = await person("貸した人B");
      const friend = await person("借りた人");
      const a = await createContact(ownerA.id);
      const b = await createContact(ownerB.id);
      expect((await accept(friend, (await issue(ownerA, a.id)).token)).status).toBe(200);
      expect((await accept(friend, (await issue(ownerB, b.id)).token)).status).toBe(200);
    });
  });

  it("writes nothing at all if the second write fails (all or nothing)", async () => {
    const owner = await person("貸した人");
    const friend = await person("借りた人");
    const contact = await createContact(owner.id);
    const { token } = await issue(owner, contact.id);

    // Make marking the invitation as used fail, after the contact has already been linked.
    await env.DB.exec(
      "CREATE TRIGGER fail_invite_use BEFORE UPDATE OF used_at ON invites BEGIN SELECT RAISE(ABORT, 'boom-secret-detail'); END;",
    );
    try {
      const res = await accept(friend, token);
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(JSON.parse(text)).toMatchObject({ error: { code: "server_error" } });
      expect(text).not.toMatch(/boom|secret|trigger|sqlite|SQL|UPDATE/i);
      expect(await dbContact(contact.id)).toMatchObject({
        linkedUserId: null,
        linkedAt: null,
        consentedAt: null,
      });
      expect((await allInvites())[0]?.usedAt).toBeNull();
    } finally {
      await env.DB.exec("DROP TRIGGER fail_invite_use;");
    }
    expect((await accept(friend, token)).status).toBe(200);
  });
});

describe("after linking", () => {
  it("lets the person leave: the contact is unlinked and a new invitation can be issued", async () => {
    const owner = await person("貸した人");
    const friend = await person("借りた人");
    const contact = await createContact(owner.id);
    await accept(friend, (await issue(owner, contact.id)).token);
    await request("DELETE", "/api/me", friend);
    expect(await dbContact(contact.id)).toMatchObject({
      linkedUserId: null,
      linkedAt: null,
      consentedAt: null,
      mutedAt: null,
    });
  });
});

describe("responses and logs", () => {
  it("are not cached (the issue response carries the token)", async () => {
    const owner = await person("貸した人");
    const res = await request(
      "POST",
      `/api/contacts/${(await createContact(owner.id)).id}/invites`,
      owner,
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("never log tokens, hashes, names or IDs, on success or on failure", async () => {
    const owner = await person("秘密の貸した人", { lineUserId: "U-test-owner-secret" });
    const friend = await person("秘密の借りた人", { lineUserId: "U-test-friend-secret" });
    const contact = await createContact(owner.id, { name: "秘密の呼び名" });
    const { token } = await issue(owner, contact.id);

    await view(friend, token);
    await accept(friend, "bad-token-secret"); // 404
    await accept(friend, token, { consent: false }); // 400
    await accept(owner, token); // 403
    await accept(friend, token); // 200
    await accept(friend, token); // 410
    await request("POST", `/api/contacts/${contact.id}/invites`, owner); // 409

    // and a failure inside the transaction
    const other = await createContact(owner.id, { name: "別の相手" });
    const second = await issue(owner, other.id);
    await env.DB.exec(
      "CREATE TRIGGER fail_invite_use BEFORE UPDATE OF used_at ON invites BEGIN SELECT RAISE(ABORT, 'boom-secret-detail'); END;",
    );
    try {
      const third = await person("三人目", { lineUserId: "U-test-third-secret" });
      await accept(third, second.token); // 500
    } finally {
      await env.DB.exec("DROP TRIGGER fail_invite_use;");
    }

    const output = logged.join("\n");
    for (const secret of [
      token,
      second.token,
      await sha256Hex(token),
      "bad-token-secret",
      "秘密",
      "U-test-",
      "boom-secret-detail",
      owner.id,
      friend.id,
      contact.id,
    ]) {
      expect(output).not.toContain(secret);
    }
  });
});
