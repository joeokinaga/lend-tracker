import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../auth/token";
import { contacts, invites } from "../db/schema";
import { createContact, createUser, testDb } from "../test/factories";
import { linkContactWithInvite } from "./repository";

// `acceptInvite` checks the invitation and the contact first, so these cases never reach the SQL
// guards of the write through the API. They matter when the state changes between that check and
// the write (two people accepting at the same moment). Here the write is called directly, in the
// states the check would have refused, and it must still refuse.

const NOW = new Date("2026-12-12T00:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;

async function setup(inviteOverrides: Partial<typeof invites.$inferInsert> = {}) {
  const owner = await createUser();
  const friend = await createUser();
  const contact = await createContact(owner.id);
  const [invite] = await testDb()
    .insert(invites)
    .values({
      contactId: contact.id,
      tokenHash: await sha256Hex(crypto.randomUUID()),
      expiresAt: new Date(NOW.getTime() + DAY_MS).toISOString(),
      ...inviteOverrides,
    })
    .returning();
  if (!invite) throw new Error("no invite");
  const ref = { inviteId: invite.id, contactId: contact.id };
  const contactNow = async () =>
    (await testDb().select().from(contacts).where(eq(contacts.id, contact.id)))[0];
  const inviteNow = async () =>
    (await testDb().select().from(invites).where(eq(invites.id, invite.id)))[0];
  return { owner, friend, contact, invite, ref, contactNow, inviteNow };
}

describe("linkContactWithInvite (the guarded write behind accepting)", () => {
  it("links the contact and uses the invitation up, together", async () => {
    const s = await setup();
    expect(await linkContactWithInvite(testDb(), s.ref, s.friend.id, NOW)).toBe(true);
    expect(await s.contactNow()).toMatchObject({
      linkedUserId: s.friend.id,
      linkedAt: NOW.toISOString(),
      consentedAt: NOW.toISOString(),
    });
    expect((await s.inviteNow())?.usedAt).toBe(NOW.toISOString());
  });

  it("refuses an invitation that was already used, even though the contact is unlinked", async () => {
    // e.g. the first accepter linked and later unlinked: the dead link must stay dead
    const s = await setup({ usedAt: "2026-12-01T00:00:00.000Z" });
    expect(await linkContactWithInvite(testDb(), s.ref, s.friend.id, NOW)).toBe(false);
    expect(await s.contactNow()).toMatchObject({
      linkedUserId: null,
      linkedAt: null,
      consentedAt: null,
    });
    expect((await s.inviteNow())?.usedAt).toBe("2026-12-01T00:00:00.000Z");
  });

  it("refuses an expired invitation, at the exact expiry and after it", async () => {
    const s = await setup({ expiresAt: NOW.toISOString() });
    expect(await linkContactWithInvite(testDb(), s.ref, s.friend.id, NOW)).toBe(false);
    expect(
      await linkContactWithInvite(testDb(), s.ref, s.friend.id, new Date(NOW.getTime() + 1)),
    ).toBe(false);
    expect((await s.contactNow())?.linkedUserId).toBeNull();
    expect((await s.inviteNow())?.usedAt).toBeNull();
  });

  it("accepts one millisecond before the expiry", async () => {
    const s = await setup({ expiresAt: new Date(NOW.getTime() + 1).toISOString() });
    expect(await linkContactWithInvite(testDb(), s.ref, s.friend.id, NOW)).toBe(true);
  });

  it("refuses when the contact already has another counterpart, and leaves the invitation unused", async () => {
    const s = await setup();
    const first = await createUser();
    await testDb()
      .update(contacts)
      .set({ linkedUserId: first.id })
      .where(eq(contacts.id, s.contact.id));

    expect(await linkContactWithInvite(testDb(), s.ref, s.friend.id, NOW)).toBe(false);
    expect((await s.contactNow())?.linkedUserId).toBe(first.id);
    // the invitation must not be spent by a link that did not happen
    expect((await s.inviteNow())?.usedAt).toBeNull();
  });

  it("does not overwrite the time the invitation was used when the same person submits again", async () => {
    const s = await setup();
    const first = new Date(NOW.getTime());
    const later = new Date(NOW.getTime() + 60_000);
    expect(await linkContactWithInvite(testDb(), s.ref, s.friend.id, first)).toBe(true);
    expect(await linkContactWithInvite(testDb(), s.ref, s.friend.id, later)).toBe(false);
    expect((await s.inviteNow())?.usedAt).toBe(first.toISOString());
    expect((await s.contactNow())?.linkedAt).toBe(first.toISOString());
  });

  it("refuses the second of two accepts on the same invitation", async () => {
    const s = await setup();
    const other = await createUser();
    expect(await linkContactWithInvite(testDb(), s.ref, s.friend.id, NOW)).toBe(true);
    expect(await linkContactWithInvite(testDb(), s.ref, other.id, NOW)).toBe(false);
    expect((await s.contactNow())?.linkedUserId).toBe(s.friend.id);
  });

  it("writes nothing when this person is already linked to another contact of the same owner", async () => {
    const s = await setup();
    await createContact(s.owner.id, { linkedUserId: s.friend.id });
    await expect(linkContactWithInvite(testDb(), s.ref, s.friend.id, NOW)).rejects.toThrow();
    expect((await s.contactNow())?.linkedUserId).toBeNull();
    expect((await s.inviteNow())?.usedAt).toBeNull();
  });
});
