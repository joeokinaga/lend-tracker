import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { loans } from "../db/schema";
import { createContact, createLoan, createUser, testDb } from "../test/factories";
import { deleteLoan, findLoan, listLoans, setReturned, updateLoan } from "./repository";

// The routes also check ownership before they call these, so route tests cannot reach a missing
// owner condition here. These tests call the repository directly: every function must refuse a
// loan that belongs to someone else on its own (DESIGN.md §5).

const NOW = new Date("2026-12-12T00:00:00Z");

async function setup() {
  const owner = await createUser();
  const intruder = await createUser();
  const contact = await createContact(owner.id);
  const loan = await createLoan(owner.id, contact.id, { amountYen: 3000, memo: "元のメモ" });
  const stored = async () => (await testDb().select().from(loans).where(eq(loans.id, loan.id)))[0];
  return { owner, intruder, contact, loan, stored };
}

describe("loan repository requires the owner", () => {
  it("findLoan returns null for someone else's loan, and the loan for its owner", async () => {
    const { owner, intruder, loan } = await setup();
    expect(await findLoan(testDb(), intruder.id, loan.id)).toBeNull();
    expect((await findLoan(testDb(), owner.id, loan.id))?.loan.id).toBe(loan.id);
  });

  it("listLoans never includes someone else's loans", async () => {
    const { owner, intruder, loan } = await setup();
    expect(await listLoans(testDb(), intruder.id, {})).toEqual([]);
    expect((await listLoans(testDb(), owner.id, {})).map((r) => r.loan.id)).toEqual([loan.id]);
  });

  it("updateLoan changes nothing and reports false for someone else's loan", async () => {
    const { owner, intruder, loan, stored } = await setup();
    const refused = await updateLoan(
      testDb(),
      intruder.id,
      loan.id,
      { amountYen: 1, memo: "乗っ取り" },
      NOW,
    );
    expect(refused).toBe(false);
    expect(await stored()).toMatchObject({ amountYen: 3000, memo: "元のメモ" });

    expect(await updateLoan(testDb(), owner.id, loan.id, { amountYen: 4000 }, NOW)).toBe(true);
    expect((await stored())?.amountYen).toBe(4000);
  });

  it("deleteLoan removes nothing and reports false for someone else's loan", async () => {
    const { owner, intruder, loan, stored } = await setup();
    expect(await deleteLoan(testDb(), intruder.id, loan.id)).toBe(false);
    expect(await stored()).toBeDefined();
    expect(await deleteLoan(testDb(), owner.id, loan.id)).toBe(true);
    expect(await stored()).toBeUndefined();
  });

  it("setReturned changes nothing and reports false for someone else's loan, both ways", async () => {
    const { owner, intruder, loan, stored } = await setup();
    expect(await setReturned(testDb(), intruder.id, loan.id, NOW, NOW)).toBe(false);
    expect((await stored())?.returnedAt).toBeNull();

    expect(await setReturned(testDb(), owner.id, loan.id, NOW, NOW)).toBe(true);
    expect(await setReturned(testDb(), intruder.id, loan.id, null, NOW)).toBe(false);
    expect((await stored())?.returnedAt).toBe(NOW.toISOString());
  });
});
