// Development / demo seed data (T04). Imported by scripts/seed.ts (plain Node) and by tests, so it
// has no imports and no runtime-specific globals.
//
// Everything here is fictional: fake LINE IDs, made-up names and memos. Never put real data here.
// All IDs are fixed so that re-running the seed replaces the previous seed rows instead of adding
// duplicates, and never touches rows that are not seed rows.

export const SEED_USER_IDS = ["seed-user-1", "seed-user-2"] as const;

const DAY_MS = 24 * 60 * 60 * 1000;

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

function quote(value: string | number | null): string {
  if (value === null) return "NULL";
  if (typeof value === "number") return String(value);
  return `'${value.replaceAll("'", "''")}'`;
}

function insert(table: string, row: Record<string, string | number | null>): string {
  const columns = Object.keys(row).join(", ");
  const values = Object.values(row).map(quote).join(", ");
  return `INSERT INTO ${table} (${columns}) VALUES (${values});`;
}

/**
 * SQL (one statement per line) that resets the seed rows and inserts them again.
 *
 * @param today JST calendar date 'YYYY-MM-DD'. Passed in (never read from the clock) so that
 *   "overdue" and "due tomorrow" are right whenever the seed is run, and tests can fix it.
 */
export function buildSeedSql(today: string): string {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(today) ||
    new Date(`${today}T00:00:00Z`).toISOString().slice(0, 10) !== today
  ) {
    throw new RangeError("today must be a real calendar date in YYYY-MM-DD form");
  }
  const day = (offset: number) => addDays(today, offset);
  const at = (offset: number) => `${day(offset)}T03:00:00.000Z`;

  const [owner, friend] = SEED_USER_IDS;
  const ids = (...names: string[]) => names.map((n) => quote(n)).join(", ");

  const lines: string[] = [
    // Users cascade to sessions, contacts, loans and notification history. The linked user is
    // deleted in the same statement, so no contact is left pointing at a half-deleted user.
    `DELETE FROM users WHERE id IN (${ids(...SEED_USER_IDS)});`,

    insert("users", {
      id: owner,
      line_user_id: "U-seed-owner",
      display_name: "デモ太郎",
      is_friend: 1,
    }),
    insert("users", {
      id: friend,
      line_user_id: "U-seed-friend",
      display_name: "デモ花子",
      is_friend: 1,
    }),

    // Owner's contacts: one not linked, one linked (the friend consented to notifications).
    insert("contacts", { id: "seed-contact-1", owner_user_id: owner, name: "田中さん" }),
    insert("contacts", {
      id: "seed-contact-2",
      owner_user_id: owner,
      name: "鈴木さん",
      linked_user_id: friend,
      linked_at: at(-30),
      consented_at: at(-30),
    }),
    // The friend's own contact, so authorization tests and demos have a second user's data.
    insert("contacts", { id: "seed-contact-3", owner_user_id: friend, name: "山田さん" }),
  ];

  const loan = (row: {
    id: string;
    owner: string;
    contact: string;
    direction: "lent" | "borrowed";
    amountYen: number;
    lentOn: number;
    dueOn: number | null;
    memo: string | null;
    returnedOn?: number;
  }) =>
    insert("loans", {
      id: row.id,
      owner_user_id: row.owner,
      contact_id: row.contact,
      direction: row.direction,
      kind: "money",
      amount_yen: row.amountYen,
      lent_on: day(row.lentOn),
      due_on: row.dueOn === null ? null : day(row.dueOn),
      memo: row.memo,
      returned_at: row.returnedOn === undefined ? null : at(row.returnedOn),
    });

  lines.push(
    // Overdue by 5 days, unlinked contact -> forward message to the owner.
    loan({
      id: "seed-loan-1",
      owner,
      contact: "seed-contact-1",
      direction: "lent",
      amountYen: 5000,
      lentOn: -20,
      dueOn: -5,
      memo: "ランチ代",
    }),
    // Due tomorrow, linked contact -> notification goes to the borrower directly.
    loan({
      id: "seed-loan-2",
      owner,
      contact: "seed-contact-2",
      direction: "lent",
      amountYen: 12000,
      lentOn: -10,
      dueOn: 1,
      memo: "チケット代の立て替え",
    }),
    // No due date -> never notified.
    loan({
      id: "seed-loan-3",
      owner,
      contact: "seed-contact-1",
      direction: "lent",
      amountYen: 3000,
      lentOn: -3,
      dueOn: null,
      memo: null,
    }),
    // Already returned -> never notified.
    loan({
      id: "seed-loan-4",
      owner,
      contact: "seed-contact-1",
      direction: "lent",
      amountYen: 8000,
      lentOn: -40,
      dueOn: -30,
      memo: "飲み会の立て替え",
      returnedOn: -28,
    }),
    // The owner is the borrower -> notification goes to the owner.
    loan({
      id: "seed-loan-5",
      owner,
      contact: "seed-contact-1",
      direction: "borrowed",
      amountYen: 2500,
      lentOn: -5,
      dueOn: 7,
      memo: "交通費",
    }),
    // Overdue by exactly 7 days, linked contact (d = 7 is a notify day).
    loan({
      id: "seed-loan-6",
      owner,
      contact: "seed-contact-2",
      direction: "lent",
      amountYen: 4000,
      lentOn: -30,
      dueOn: -7,
      memo: "本の代金",
    }),
    // Same contact, direction and due date as loan 1 -> shown as one group (DESIGN.md §11).
    loan({
      id: "seed-loan-7",
      owner,
      contact: "seed-contact-1",
      direction: "lent",
      amountYen: 1500,
      lentOn: -18,
      dueOn: -5,
      memo: "コーヒー代",
    }),
    // The friend's own record, overdue by 1 day.
    loan({
      id: "seed-loan-8",
      owner: friend,
      contact: "seed-contact-3",
      direction: "lent",
      amountYen: 6000,
      lentOn: -8,
      dueOn: -1,
      memo: "映画代",
    }),
  );

  return lines.join("\n");
}
