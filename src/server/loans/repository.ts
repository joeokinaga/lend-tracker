import { and, asc, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { contacts, loans } from "../db/schema";

// Every function takes `ownerUserId` and puts it in the WHERE clause (DESIGN.md §5). A loan that
// belongs to someone else is "not found": the caller cannot tell it from one that does not exist.

export type LoanStatus = "open" | "returned";

export type LoanRow = {
  loan: typeof loans.$inferSelect;
  contactName: string;
  /** JST date of the latest notification that reached the other person, or null. */
  lastNotifiedOn: string | null;
};

// The date of the latest message actually delivered ('sent') to the other person ('borrower'
// audience). Messages to the owner themselves (forward, self) are not "the other person was
// notified", so they do not count. Planned, cancelled and failed items never show up here.
const lastNotifiedOn = sql<string | null>`(
  SELECT max(d.jst_date)
  FROM notification_items i
  JOIN notification_deliveries d ON d.id = i.delivery_id
  WHERE i.loan_id = ${loans.id} AND i.status = 'sent' AND i.audience = 'borrower'
)`;

const columns = { loan: loans, contactName: contacts.name, lastNotifiedOn };

export async function listLoans(
  db: Db,
  ownerUserId: string,
  filter: { status?: LoanStatus | undefined; contactId?: string | undefined },
): Promise<LoanRow[]> {
  const where = and(
    eq(loans.ownerUserId, ownerUserId),
    filter.status === "open" ? isNull(loans.returnedAt) : undefined,
    filter.status === "returned" ? isNotNull(loans.returnedAt) : undefined,
    filter.contactId ? eq(loans.contactId, filter.contactId) : undefined,
  );
  // Open (and mixed) lists: soonest due first, no due date last. Returned: latest returned first.
  const order =
    filter.status === "returned"
      ? [desc(loans.returnedAt), asc(loans.id)]
      : [
          sql`${loans.dueOn} IS NULL`,
          asc(loans.dueOn),
          asc(loans.lentOn),
          asc(loans.createdAt),
          asc(loans.id),
        ];
  return db
    .select(columns)
    .from(loans)
    .innerJoin(contacts, eq(contacts.id, loans.contactId))
    .where(where)
    .orderBy(...order);
}

export async function findLoan(db: Db, ownerUserId: string, id: string): Promise<LoanRow | null> {
  const [row] = await db
    .select(columns)
    .from(loans)
    .innerJoin(contacts, eq(contacts.id, loans.contactId))
    .where(and(eq(loans.id, id), eq(loans.ownerUserId, ownerUserId)))
    .limit(1);
  return row ?? null;
}

export type LoanValues = {
  contactId: string;
  direction: "lent" | "borrowed";
  amountYen: number;
  lentOn: string;
  dueOn: string | null;
  memo: string | null;
};

/** Callers must have checked that `values.contactId` is one of the owner's contacts. */
export async function createLoan(db: Db, ownerUserId: string, values: LoanValues): Promise<string> {
  const [row] = await db
    .insert(loans)
    .values({ ownerUserId, kind: "money", ...values })
    .returning({ id: loans.id });
  if (!row) throw new Error("failed to insert loan");
  return row.id;
}

/** Callers must have checked that `values.contactId` (if given) is one of the owner's contacts. */
export async function updateLoan(
  db: Db,
  ownerUserId: string,
  id: string,
  values: Partial<LoanValues>,
  now: Date,
): Promise<boolean> {
  const rows = await db
    .update(loans)
    .set({ ...values, updatedAt: now.toISOString() })
    .where(and(eq(loans.id, id), eq(loans.ownerUserId, ownerUserId)))
    .returning({ id: loans.id });
  return rows.length > 0;
}

export async function deleteLoan(db: Db, ownerUserId: string, id: string): Promise<boolean> {
  // Notification history of this loan goes with it (ON DELETE CASCADE, DESIGN.md §4).
  const rows = await db
    .delete(loans)
    .where(and(eq(loans.id, id), eq(loans.ownerUserId, ownerUserId)))
    .returning({ id: loans.id });
  return rows.length > 0;
}

/**
 * Marks the loan returned (`returnedAt` = the time) or open again (`null`). Only an actual change
 * is written, so returning an already returned loan keeps its first returned time. Whether or not
 * anything changed, the result is true if the owner has this loan.
 */
export async function setReturned(
  db: Db,
  ownerUserId: string,
  id: string,
  returnedAt: Date | null,
  now: Date,
): Promise<boolean> {
  await db
    .update(loans)
    .set({ returnedAt: returnedAt ? returnedAt.toISOString() : null, updatedAt: now.toISOString() })
    .where(
      and(
        eq(loans.id, id),
        eq(loans.ownerUserId, ownerUserId),
        returnedAt ? isNull(loans.returnedAt) : isNotNull(loans.returnedAt),
      ),
    );
  const [row] = await db
    .select({ id: loans.id })
    .from(loans)
    .where(and(eq(loans.id, id), eq(loans.ownerUserId, ownerUserId)))
    .limit(1);
  return row !== undefined;
}
