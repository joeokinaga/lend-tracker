import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../app";
import { createSession } from "../auth/session";
import { contacts, loans, users } from "../db/schema";
import { createContact, createLoan, createUser, testDb } from "../test/factories";

// 2026-12-12 09:00 JST.
const NOW = new Date("2026-12-12T00:00:00Z");
let clock = NOW;
const app = createApp({ now: () => clock });
const COOKIE = "__Host-session";

type Person = { id: string; cookie: string };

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
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  );

type SharedJson = {
  links: { contactId: string; lenderName: string; isMuted: boolean }[];
  loans: {
    id: string;
    contactId: string;
    lenderName: string;
    amountYen: number;
    lentOn: string;
    dueOn: string | null;
    returnedAt: string | null;
    isOverdue: boolean;
  }[];
};
const shared = async (who: Person) =>
  (await (await request("GET", "/api/shared/loans", who)).json()) as SharedJson;

const dbContact = async (id: string) =>
  (await testDb().select().from(contacts).where(eq(contacts.id, id)))[0];

/**
 * - alice lends to bob (contact A1, linked) and has other records that bob must not see
 * - carol lends to bob too (contact C2, muted) and to dave (C1)
 * - bob is the counterpart under test; dave is an unrelated third person
 */
async function world() {
  const alice = await person("アリス", "U-test-alice-secret");
  const bob = await person("ボブ", "U-test-bob-secret");
  const carol = await person("キャロル");
  const dave = await person("デイブ");

  const linked = {
    linkedAt: "2026-11-20T00:00:00.000Z",
    consentedAt: "2026-11-20T00:00:00.000Z",
  };
  const a1 = await createContact(alice.id, {
    name: "アリスの秘密の呼び名",
    linkedUserId: bob.id,
    ...linked,
  });
  const a2 = await createContact(alice.id, { name: "アリスの未連携の相手" });
  const c1 = await createContact(carol.id, {
    name: "キャロルの相手（デイブ）",
    linkedUserId: dave.id,
    ...linked,
  });
  const c2 = await createContact(carol.id, {
    name: "キャロルの秘密の呼び名",
    linkedUserId: bob.id,
    mutedAt: "2026-12-01T00:00:00.000Z",
    ...linked,
  });

  const la1 = await createLoan(alice.id, a1.id, {
    amountYen: 1000,
    lentOn: "2026-12-01",
    dueOn: "2026-12-20",
    memo: "アリスの秘密のメモ",
  });
  const la2 = await createLoan(alice.id, a1.id, {
    amountYen: 2000,
    lentOn: "2026-11-01",
    dueOn: "2026-11-10",
    returnedAt: "2026-11-12T00:00:00.000Z",
    memo: "返済済みの秘密のメモ",
  });
  const la3 = await createLoan(alice.id, a1.id, {
    direction: "borrowed",
    amountYen: 3000,
    memo: "アリスがボブから借りた秘密",
  });
  const la4 = await createLoan(alice.id, a2.id, { amountYen: 4000, memo: "未連携の人の秘密" });
  const lc1 = await createLoan(carol.id, c1.id, { amountYen: 5000, memo: "デイブ宛ての秘密" });
  const lc2 = await createLoan(carol.id, c2.id, {
    amountYen: 6000,
    lentOn: "2026-12-02",
    dueOn: "2026-12-05",
    memo: "キャロルの秘密のメモ",
  });

  return { alice, bob, carol, dave, a1, a2, c1, c2, la1, la2, la3, la4, lc1, lc2 };
}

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

describe("every shared endpoint needs a login", () => {
  const calls: [string, string][] = [
    ["GET", "/api/shared/loans"],
    ["PUT", "/api/shared/links/some-id/mute"],
    ["DELETE", "/api/shared/links/some-id/mute"],
    ["DELETE", "/api/shared/links/some-id"],
  ];
  for (const [method, path] of calls) {
    it(`${method} ${path} is 401 without a session`, async () => {
      const res = await request(method, path);
      expect(res.status).toBe(401);
    });
  }
});

describe("GET /api/shared/loans: what the counterpart sees", () => {
  it("lists the loans lent to me, from every lender, and nothing else", async () => {
    const w = await world();
    const body = await shared(w.bob);
    expect(body.loans.map((l) => l.id).sort()).toEqual([w.la1.id, w.la2.id, w.lc2.id].sort());
    expect(body.links.map((l) => l.contactId).sort()).toEqual([w.a1.id, w.c2.id].sort());
  });

  it("does not show the lender's own debts to me, other contacts, or other people's links", async () => {
    const w = await world();
    const ids = (await shared(w.bob)).loans.map((l) => l.id);
    expect(ids).not.toContain(w.la3.id); // alice borrowed from bob: not addressed to bob
    expect(ids).not.toContain(w.la4.id); // alice's contact that is not linked
    expect(ids).not.toContain(w.lc1.id); // carol's loan to dave
  });

  it("shows exactly these fields, and no memo key, contact name or internal data", async () => {
    const w = await world();
    const res = await request("GET", "/api/shared/loans", w.bob);
    const text = await res.text();
    const body = JSON.parse(text) as SharedJson;

    for (const loan of body.loans) {
      expect(Object.keys(loan).sort()).toEqual([
        "amountYen",
        "contactId",
        "dueOn",
        "id",
        "isOverdue",
        "lenderName",
        "lentOn",
        "returnedAt",
      ]);
    }
    for (const link of body.links) {
      expect(Object.keys(link).sort()).toEqual(["contactId", "isMuted", "lenderName"]);
    }
    // The memo is not null or hidden: the key and its text do not exist in the answer at all.
    expect(text).not.toMatch(/"memo"|memo/i);
    expect(text).not.toMatch(/秘密/);
    // the lender's name for this contact (呼び名), IDs of people, LINE IDs, notification history
    expect(text).not.toMatch(
      /アリスの秘密の呼び名|キャロルの秘密の呼び名|U-test-|ownerUserId|linkedUserId|lineUserId|lastNotifiedOn|createdAt|direction|kind/,
    );
    expect(text).not.toContain(w.alice.id);
    expect(text).not.toContain(w.carol.id);
    expect(text).not.toContain(w.bob.id);
  });

  it("shows the lender's LINE display name, not the name they gave the contact", async () => {
    const w = await world();
    const body = await shared(w.bob);
    expect(body.loans.find((l) => l.id === w.la1.id)?.lenderName).toBe("アリス");
    expect(body.loans.find((l) => l.id === w.lc2.id)?.lenderName).toBe("キャロル");
    expect(body.links.map((l) => l.lenderName).sort()).toEqual(["アリス", "キャロル"]);
  });

  it("shows the amounts and dates as recorded", async () => {
    const w = await world();
    const loan = (await shared(w.bob)).loans.find((l) => l.id === w.la1.id);
    expect(loan).toMatchObject({
      contactId: w.a1.id,
      amountYen: 1000,
      lentOn: "2026-12-01",
      dueOn: "2026-12-20",
      returnedAt: null,
      isOverdue: false,
    });
  });

  it("shows which links are muted, and still lists a muted lender's loans", async () => {
    const w = await world();
    const body = await shared(w.bob);
    expect(body.links.find((l) => l.contactId === w.a1.id)?.isMuted).toBe(false);
    expect(body.links.find((l) => l.contactId === w.c2.id)?.isMuted).toBe(true);
    expect(body.loans.map((l) => l.id)).toContain(w.lc2.id);
  });

  it("puts open loans first by due date (no due date last), then returned ones", async () => {
    const w = await world();
    await createLoan(w.alice.id, w.a1.id, { amountYen: 1, dueOn: null });
    await createLoan(w.alice.id, w.a1.id, {
      amountYen: 2,
      dueOn: "2026-12-03",
      lentOn: "2026-12-01",
    });
    const amounts = (await shared(w.bob)).loans.map((l) => l.amountYen);
    // open by due date: 12-03 (2), 12-05 (6000), 12-20 (1000), none (1); then returned: 2000
    expect(amounts).toEqual([2, 6000, 1000, 1, 2000]);
  });

  it("follows what the lender changes: edits, deletions and renames", async () => {
    const w = await world();
    await request("PATCH", `/api/loans/${w.la1.id}`, w.alice, { amountYen: 1234 });
    expect((await shared(w.bob)).loans.find((l) => l.id === w.la1.id)?.amountYen).toBe(1234);
    await request("DELETE", `/api/loans/${w.la1.id}`, w.alice);
    expect((await shared(w.bob)).loans.map((l) => l.id)).not.toContain(w.la1.id);
    await testDb().update(users).set({ displayName: "アリス改" }).where(eq(users.id, w.alice.id));
    expect((await shared(w.bob)).links.map((l) => l.lenderName)).toContain("アリス改");
  });

  describe("isOverdue follows today in JST", () => {
    it("is false on the due date and true from the next JST day", async () => {
      const w = await world();
      const overdueAt = (iso: string) => {
        clock = new Date(iso);
        return shared(w.bob).then((b) => b.loans.find((l) => l.id === w.lc2.id)?.isOverdue);
      };
      expect(await overdueAt("2026-12-05T14:59:59Z")).toBe(false); // 23:59:59 JST on the due date
      expect(await overdueAt("2026-12-05T15:00:00Z")).toBe(true); // 00:00:00 JST the next day
    });

    it("is false once returned", async () => {
      const w = await world();
      const returned = (await shared(w.bob)).loans.find((l) => l.id === w.la2.id);
      expect(returned?.isOverdue).toBe(false);
    });
  });

  it("is an empty answer for someone who is nobody's counterpart, including the lenders themselves", async () => {
    const w = await world();
    for (const who of [w.alice, w.carol, w.dave]) {
      const body = await shared(who);
      if (who === w.dave) {
        // dave IS carol's counterpart (C1) and sees only that
        expect(body.loans.map((l) => l.id)).toEqual([w.lc1.id]);
      } else {
        expect(body).toEqual({ links: [], loans: [] });
      }
    }
  });

  it("is not cached", async () => {
    const w = await world();
    expect((await request("GET", "/api/shared/loans", w.bob)).headers.get("cache-control")).toBe(
      "no-store",
    );
  });
});

describe("the counterpart cannot change anything of the lender's", () => {
  it("answers 404 to every write on the lender's loans and contacts", async () => {
    const w = await world();
    const before = await testDb().select().from(loans);
    const attempts: [string, string, unknown?][] = [
      ["PATCH", `/api/loans/${w.la1.id}`, { amountYen: 1 }],
      ["DELETE", `/api/loans/${w.la1.id}`],
      ["POST", `/api/loans/${w.la1.id}/return`],
      ["DELETE", `/api/loans/${w.la2.id}/return`],
      ["GET", `/api/loans/${w.la1.id}`],
      ["PATCH", `/api/contacts/${w.a1.id}`, { name: "x" }],
      ["DELETE", `/api/contacts/${w.a1.id}`],
      ["POST", `/api/contacts/${w.a1.id}/invites`],
    ];
    for (const [method, path, body] of attempts) {
      const res = await request(method, path, w.bob, body);
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    expect(await testDb().select().from(loans)).toEqual(before);
  });

  it("has no write endpoints under /api/shared (404)", async () => {
    const w = await world();
    const writes: [string, string][] = [
      ["POST", "/api/shared/loans"],
      ["PATCH", `/api/shared/loans/${w.la1.id}`],
      ["PUT", `/api/shared/loans/${w.la1.id}`],
      ["DELETE", `/api/shared/loans/${w.la1.id}`],
      ["POST", `/api/shared/loans/${w.la1.id}/return`],
    ];
    for (const [method, path] of writes) {
      const res = await request(method, path, w.bob, { amountYen: 1 });
      expect(res.status, `${method} ${path}`).toBe(404);
    }
  });

  it("does not give the lender any view of the counterpart's side", async () => {
    const w = await world();
    // alice is only a lender; bob's links are none of her business
    const res = await request("PUT", `/api/shared/links/${w.a1.id}/mute`, w.alice);
    expect(res.status).toBe(404);
    expect((await dbContact(w.a1.id))?.mutedAt).toBeNull();
  });
});

describe("stopping and resuming notifications", () => {
  it("PUT mutes: the time is recorded, the answer says so, loans and link are untouched", async () => {
    const w = await world();
    const res = await request("PUT", `/api/shared/links/${w.a1.id}/mute`, w.bob);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ contactId: w.a1.id, isMuted: true });
    expect(await dbContact(w.a1.id)).toMatchObject({
      mutedAt: NOW.toISOString(),
      linkedUserId: w.bob.id,
      consentedAt: "2026-11-20T00:00:00.000Z",
    });
    expect((await shared(w.bob)).links.find((l) => l.contactId === w.a1.id)?.isMuted).toBe(true);
    expect((await shared(w.bob)).loans.map((l) => l.id)).toContain(w.la1.id);
  });

  it("is idempotent: muting twice keeps the first time", async () => {
    const w = await world();
    await request("PUT", `/api/shared/links/${w.a1.id}/mute`, w.bob);
    clock = new Date(NOW.getTime() + 60_000);
    expect((await request("PUT", `/api/shared/links/${w.a1.id}/mute`, w.bob)).status).toBe(200);
    expect((await dbContact(w.a1.id))?.mutedAt).toBe(NOW.toISOString());
  });

  it("DELETE resumes, and is idempotent too", async () => {
    const w = await world();
    const res = await request("DELETE", `/api/shared/links/${w.c2.id}/mute`, w.bob);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ contactId: w.c2.id, isMuted: false });
    expect((await dbContact(w.c2.id))?.mutedAt).toBeNull();
    expect((await request("DELETE", `/api/shared/links/${w.c2.id}/mute`, w.bob)).status).toBe(200);
  });

  it("only affects the one link: another lender's link stays as it was", async () => {
    const w = await world();
    await request("PUT", `/api/shared/links/${w.a1.id}/mute`, w.bob);
    expect((await dbContact(w.c2.id))?.mutedAt).toBe("2026-12-01T00:00:00.000Z");
  });

  it("is 404 for everyone who is not that link's counterpart, and for unknown IDs, changing nothing", async () => {
    const w = await world();
    const before = await testDb().select().from(contacts);
    const results = [
      await request("PUT", `/api/shared/links/${w.a1.id}/mute`, w.dave), // a third person
      await request("PUT", `/api/shared/links/${w.a1.id}/mute`, w.alice), // the lender
      await request("PUT", `/api/shared/links/${w.c1.id}/mute`, w.bob), // someone else's link
      await request("PUT", `/api/shared/links/${w.a2.id}/mute`, w.bob), // an unlinked contact
      await request("DELETE", `/api/shared/links/${w.c2.id}/mute`, w.dave),
      await request("PUT", "/api/shared/links/unknown/mute", w.bob),
    ];
    for (const res of results) expect(res.status).toBe(404);
    const bodies = await Promise.all(results.map((r) => r.json()));
    for (const body of bodies) expect(body).toEqual(bodies[0]);
    expect(await testDb().select().from(contacts)).toEqual(before);
  });

  it("is not visible to the lender in the contacts list", async () => {
    const w = await world();
    const read = async () => (await request("GET", "/api/contacts", w.alice)).text();
    const before = await read();
    await request("PUT", `/api/shared/links/${w.a1.id}/mute`, w.bob);
    expect(await read()).toBe(before);
  });
});

describe("DELETE /api/shared/links/:contactId (ending the link)", () => {
  it("clears everything that identifies the counterpart, and keeps the lender's records", async () => {
    const w = await world();
    await request("PUT", `/api/shared/links/${w.a1.id}/mute`, w.bob);
    const loansBefore = await testDb().select().from(loans);

    const res = await request("DELETE", `/api/shared/links/${w.a1.id}`, w.bob);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");

    expect(await dbContact(w.a1.id)).toMatchObject({
      id: w.a1.id,
      ownerUserId: w.alice.id,
      name: "アリスの秘密の呼び名",
      linkedUserId: null,
      linkedAt: null,
      consentedAt: null,
      mutedAt: null,
    });
    expect(await testDb().select().from(loans)).toEqual(loansBefore);
  });

  it("removes the lender's loans from my view, and leaves the other lender's", async () => {
    const w = await world();
    await request("DELETE", `/api/shared/links/${w.a1.id}`, w.bob);
    const body = await shared(w.bob);
    expect(body.loans.map((l) => l.id)).toEqual([w.lc2.id]);
    expect(body.links.map((l) => l.contactId)).toEqual([w.c2.id]);
    expect((await dbContact(w.c2.id))?.linkedUserId).toBe(w.bob.id);
  });

  it("shows the lender the contact as not linked, and lets them invite again", async () => {
    const w = await world();
    await request("DELETE", `/api/shared/links/${w.a1.id}`, w.bob);
    const list = (await (await request("GET", "/api/contacts", w.alice)).json()) as {
      contacts: { id: string; isLinked: boolean }[];
    };
    expect(list.contacts.find((c) => c.id === w.a1.id)?.isLinked).toBe(false);

    const issued = await request("POST", `/api/contacts/${w.a1.id}/invites`, w.alice);
    expect(issued.status).toBe(201);
    const { token } = (await issued.json()) as { token: string };
    // even the same person can link again, from a clean state
    const accepted = await request("POST", `/api/invites/${token}/accept`, w.bob, {
      consent: true,
    });
    expect(accepted.status).toBe(200);
    expect(await dbContact(w.a1.id)).toMatchObject({ linkedUserId: w.bob.id, mutedAt: null });
  });

  it("answers 404 the second time, since the link no longer exists", async () => {
    const w = await world();
    expect((await request("DELETE", `/api/shared/links/${w.a1.id}`, w.bob)).status).toBe(204);
    expect((await request("DELETE", `/api/shared/links/${w.a1.id}`, w.bob)).status).toBe(404);
  });

  it("is 404 for everyone who is not that link's counterpart, changing nothing", async () => {
    const w = await world();
    const before = await testDb().select().from(contacts);
    for (const [who, id] of [
      [w.dave, w.a1.id],
      [w.alice, w.a1.id],
      [w.carol, w.c2.id],
      [w.bob, w.c1.id],
      [w.bob, w.a2.id],
      [w.bob, "unknown"],
    ] as [Person, string][]) {
      expect((await request("DELETE", `/api/shared/links/${id}`, who)).status).toBe(404);
    }
    expect(await testDb().select().from(contacts)).toEqual(before);
  });
});

describe("logs", () => {
  it("never contain names, memos, LINE IDs or internal IDs, on success or on failure", async () => {
    const w = await world();
    await shared(w.bob);
    await request("PUT", `/api/shared/links/${w.a1.id}/mute`, w.bob);
    await request("DELETE", `/api/shared/links/${w.a1.id}/mute`, w.bob);
    await request("PUT", `/api/shared/links/${w.c1.id}/mute`, w.bob); // 404
    await request("DELETE", `/api/shared/links/${w.a1.id}`, w.bob);
    await request("DELETE", `/api/shared/links/${w.a1.id}`, w.bob); // 404

    const output = logged.join("\n");
    for (const secret of [
      "秘密",
      "アリス",
      "ボブ",
      "キャロル",
      "U-test-",
      w.alice.id,
      w.bob.id,
      w.a1.id,
      w.la1.id,
    ]) {
      expect(output).not.toContain(secret);
    }
  });
});
