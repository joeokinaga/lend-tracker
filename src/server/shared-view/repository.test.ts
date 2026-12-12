import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { contacts } from "../db/schema";
import { createContact, createLoan, createUser, testDb } from "../test/factories";
import { listSharedLinks, listSharedLoans, setMuted, unlink } from "./repository";

// The routes also resolve the logged-in user, so route tests cannot reach a missing counterpart
// condition here. These call the repository directly: every function must refuse anyone who is
// not the contact's counterpart on its own (DESIGN.md §5).

const NOW = new Date("2026-12-12T00:00:00Z");

async function setup() {
  const owner = await createUser();
  const counterpart = await createUser();
  const intruder = await createUser();
  const contact = await createContact(owner.id, {
    linkedUserId: counterpart.id,
    linkedAt: NOW.toISOString(),
    consentedAt: NOW.toISOString(),
  });
  const loan = await createLoan(owner.id, contact.id, { memo: "秘密のメモ" });
  const stored = async () =>
    (await testDb().select().from(contacts).where(eq(contacts.id, contact.id)))[0];
  return { owner, counterpart, intruder, contact, loan, stored };
}

describe("shared-view repository requires the counterpart", () => {
  it("listSharedLoans and listSharedLinks give the counterpart their data and nobody else", async () => {
    const s = await setup();
    expect((await listSharedLoans(testDb(), s.counterpart.id)).map((l) => l.id)).toEqual([
      s.loan.id,
    ]);
    expect((await listSharedLinks(testDb(), s.counterpart.id)).map((l) => l.contactId)).toEqual([
      s.contact.id,
    ]);
    for (const who of [s.owner, s.intruder]) {
      expect(await listSharedLoans(testDb(), who.id)).toEqual([]);
      expect(await listSharedLinks(testDb(), who.id)).toEqual([]);
    }
  });

  it("never returns the memo or the contact's name from the query itself", async () => {
    const s = await setup();
    const [loan] = await listSharedLoans(testDb(), s.counterpart.id);
    expect(Object.keys(loan ?? {}).sort()).toEqual([
      "amountYen",
      "contactId",
      "dueOn",
      "id",
      "lenderName",
      "lentOn",
      "returnedAt",
    ]);
    expect(JSON.stringify(await listSharedLinks(testDb(), s.counterpart.id))).not.toContain(
      s.contact.name,
    );
  });

  it("setMuted changes nothing and reports false for anyone else, in both directions", async () => {
    const s = await setup();
    for (const who of [s.owner, s.intruder]) {
      expect(await setMuted(testDb(), who.id, s.contact.id, NOW, NOW)).toBe(false);
    }
    expect((await s.stored())?.mutedAt).toBeNull();

    expect(await setMuted(testDb(), s.counterpart.id, s.contact.id, NOW, NOW)).toBe(true);
    for (const who of [s.owner, s.intruder]) {
      expect(await setMuted(testDb(), who.id, s.contact.id, null, NOW)).toBe(false);
    }
    expect((await s.stored())?.mutedAt).toBe(NOW.toISOString());
  });

  it("unlink changes nothing and reports false for anyone else", async () => {
    const s = await setup();
    for (const who of [s.owner, s.intruder]) {
      expect(await unlink(testDb(), who.id, s.contact.id, NOW)).toBe(false);
    }
    expect((await s.stored())?.linkedUserId).toBe(s.counterpart.id);
    expect(await unlink(testDb(), s.counterpart.id, s.contact.id, NOW)).toBe(true);
    expect(await s.stored()).toMatchObject({
      linkedUserId: null,
      linkedAt: null,
      consentedAt: null,
      mutedAt: null,
    });
  });
});
