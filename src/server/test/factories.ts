import { env } from "cloudflare:workers";
import { createDb } from "../db/client";
import { contacts, loans, notificationDeliveries, notificationItems, users } from "../db/schema";

// Small builders for tests. Values are obviously fake; never use real names or LINE IDs.

export const testDb = () => createDb(env.DB);

let seq = 0;
const next = () => {
  seq += 1;
  return seq;
};

export async function createUser(overrides: Partial<typeof users.$inferInsert> = {}) {
  const n = next();
  const [row] = await testDb()
    .insert(users)
    .values({ lineUserId: `U-test-${n}`, displayName: `テスト利用者${n}`, ...overrides })
    .returning();
  if (!row) throw new Error("failed to insert user");
  return row;
}

export async function createContact(
  ownerUserId: string,
  overrides: Partial<typeof contacts.$inferInsert> = {},
) {
  const [row] = await testDb()
    .insert(contacts)
    .values({ ownerUserId, name: `相手${next()}`, ...overrides })
    .returning();
  if (!row) throw new Error("failed to insert contact");
  return row;
}

export async function createLoan(
  ownerUserId: string,
  contactId: string,
  overrides: Partial<typeof loans.$inferInsert> = {},
) {
  const [row] = await testDb()
    .insert(loans)
    .values({
      ownerUserId,
      contactId,
      direction: "lent",
      amountYen: 3000,
      lentOn: "2026-11-01",
      dueOn: "2026-11-10",
      ...overrides,
    })
    .returning();
  if (!row) throw new Error("failed to insert loan");
  return row;
}

export async function createDelivery(
  recipientUserId: string,
  jstDate: string,
  overrides: Partial<typeof notificationDeliveries.$inferInsert> = {},
) {
  const [row] = await testDb()
    .insert(notificationDeliveries)
    .values({ recipientUserId, jstDate, ...overrides })
    .returning();
  if (!row) throw new Error("failed to insert delivery");
  return row;
}

export async function createItem(
  deliveryId: string,
  loanId: string,
  overrides: Partial<typeof notificationItems.$inferInsert> = {},
) {
  const [row] = await testDb()
    .insert(notificationItems)
    .values({
      deliveryId,
      loanId,
      dueOn: "2026-11-10",
      dayOffset: 1,
      audience: "self",
      ...overrides,
    })
    .returning();
  if (!row) throw new Error("failed to insert item");
  return row;
}

/** Drizzle wraps D1 errors; the SQLite message (e.g. "CHECK constraint failed") is in the cause chain. */
export async function expectDbError(promise: Promise<unknown>, pattern: RegExp) {
  try {
    await promise;
  } catch (error) {
    const messages: string[] = [];
    let current: unknown = error;
    while (current instanceof Error) {
      messages.push(current.message);
      current = current.cause;
    }
    if (messages.some((m) => pattern.test(m))) return;
    throw new Error(`expected DB error matching ${pattern}, got: ${messages.join(" <- ")}`);
  }
  throw new Error(`expected DB error matching ${pattern}, but the query succeeded`);
}
